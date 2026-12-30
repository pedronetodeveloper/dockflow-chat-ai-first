# Requirements — `ui-prototype-redesign`

Especificação **pixel-level** para alinhar integralmente o frontend de **`docflow-next`** ao protótipo HTML de referência (*DocFlow — Recrutamento Auditável & HR Console*), preservando 100% das APIs, regras de negócio, isolamento multi-tenant, moderação e persistência reais já implementadas.

## Escopo
- **IN:**
  - Adoção de `Inter` (`next/font/google`, pesos `300`–`700`), **`lucide-react`** e **Tailwind CSS v4** (ou tokens equivalentes estritos sem colisão com estilos legados).
  - Novo **App Shell `100dvh`** com 4 regiões fixas: Top Navigation Bar (`56px`), Left Slim Icon Rail (`48px`), Main Center Workspace (4 views comutáveis) e Right HR Console (`280px` / `300px`, colapsável).
  - Fidelidade visual e comportamental total às 4 views: **`chat` (Ártemis Chat + Canvas de Execução em Tempo Real)**, **`constellation` (`ContextualConstellation`)**, **`board` (`ProcessBoard` Kanban)** e **`architecture` (Arquitetura em Camadas)**.
  - Fidelidade total aos overlays: **`ConfirmHumanModal`**, **`ImportWizardModal`**, **`MatchExplainDrawer`** e **`Toast`** customizado (zero `alert()`/`confirm()` nativos).
  - Acessibilidade (`aria-label`, `title`, foco visível, navegação por teclado, `Esc` fechando modais/drawers, `⌘K` focando busca global).
  - Wiring **100% real** às APIs existentes de `docflow-next/src/app/api/*` (proibido manter texto estático fake de `Carlos Ribeiro` ou `285/285` quando houver dado real da API).
- **OUT:**
  - Alterar contratos REST, schemas Zod, `moderation/`, `src/lib/db/*`, `src/lib/security/*` ou `docflow-mcp-server`.
  - Criar novas tabelas/coleções no MongoDB ou novos endpoints apenas para fins visuais.

---

## Acceptance Criteria (EARS)

### AC-01 — Tipografia, Paleta, Scrollbars & Tokens Globais
- *When* qualquer página for renderizada, *the* aplicação *shall* carregar a fonte **`Inter`** (`300`, `400`, `500`, `600`, `700`) via `next/font/google`, usar fundo global **`#f4f6f9`**, área central **`#f8fafc`**, superfícies **`#ffffff`**, bordas **`#e2e8f0`**, texto primário **`#1e293b` / `#0f172a`**, e cor primária da marca **`#1d63ed`** (`--docflow-blue`).
- *When* um container possuir rolagem interna, *the* scrollbar *shall* ter largura/altura de `6px`, track transparente, thumb `#cbd5e1` arredondado (`9999px`) e hover `#94a3b8`.
- *When* elementos entrarem na tela ou o canvas estiver em estado idle, *the* UI *shall* aplicar as animações `fadeIn` (`0.25s ease-out`, `translateY(6px) → 0`) e `pulse-ring` (`2.5s infinite`, `scale 0.95 → 1.1 → 0.95`).

### AC-02 — Top Navigation Bar (`h-14` / `56px`)
- *When* o shell carregar, *the* `<header>` *shall* ter altura fixa de `56px` (`h-14`), fundo `#ffffff`, `border-b border-slate-200`, `px-4`, `z-30`, contendo:
  1. **Marca (esquerda, `w-56`):** Logo infinito SVG `#1d63ed` (`viewBox="0 0 64 32"`, `w-8 h-5`, `stroke-width="5.5"`), wordmark `DocFlow` (`font-bold text-lg tracking-tight text-slate-900`) e badge compacto emerald (`bg-emerald-50 text-emerald-700 border-emerald-200 text-[10px]`) exibindo status de saúde/auditoria real (ou contador de suítes configurado por constante/env).
  2. **Busca Global (centro, `max-w-xl`, oculta abaixo de `md`):** Input `bg-slate-100 rounded-lg pl-9 pr-12 py-1.5 text-sm` com ícone `Search`, placeholder `"Search candidatos, vagas, audit_logs..."` e chip **`⌘K`** à direita.
  3. **Controles (direita):**
     - Segmented View Switcher (`hidden lg:flex bg-slate-100 p-1 rounded-lg border border-slate-200/80 text-xs font-medium`) com 4 abas: `Ártemis Chat`, `Constelação`, `Pipeline`, `Arquitetura`. Aba ativa: `bg-white text-slate-900 shadow-sm`.
     - Botão de **Notificações** (`Bell` + dot vermelho `w-2 h-2 bg-red-500 ring-2 ring-white`) ligado a `/api/notifications`.
     - Botão **`Importar CSV`** (`hidden sm:flex bg-blue-50 text-blue-700 border-blue-200 text-xs`) abrindo `ImportWizardModal`.
     - Botão **`HR Console`** (`PanelRight`) alternando visibilidade do painel direito.
     - Avatar circular (`w-8 h-8 rounded-full bg-blue-100 text-blue-700 border-blue-200 text-xs font-semibold`) exibindo inicial do recrutador autenticado e tooltip com info de verificação.
- *When* o usuário pressionar `⌘K` (macOS) ou `Ctrl+K` (Windows/Linux), *the* UI *shall* focar o input de busca global.

### AC-03 — Left Slim Icon Rail (`w-12` / `48px`)
- *When* o workspace carregar, *the* `<aside>` esquerdo *shall* ter largura fixa `48px` (`w-12`), fundo `#ffffff`, `border-r border-slate-200`, `py-3 gap-2`, contendo:
  - **Grupo superior:** `MessageSquare` (`chat`), `Network` (`constellation`), `Kanban` (`board`), `FileSpreadsheet` (abre `ImportWizardModal`), `Layers` (`architecture`).
  - **Grupo inferior (`mt-auto`):** `ShieldCheck` (em `text-emerald-600`, abre `MatchExplainDrawer`) e `Settings` (em `text-slate-400`, exibe status de segurança/sessão via toast ou modal).
  - **Estado ativo:** `bg-blue-50 text-blue-600 border border-blue-100`; inativo: `text-slate-500 hover:bg-slate-100 hover:text-slate-900`.
  - Todos os botões *shall* possuir `title` e `aria-label` descritivos.

### AC-04 — View `chat`: Painel da Ártemis (esquerda)
- *When* `mainView === 'chat'`, *the* coluna esquerda *shall* ocupar `w-full md:w-[360px] lg:w-[400px]`, fundo `#ffffff`, `border-r border-slate-200`, `flex flex-col h-full shrink-0`:
  1. **Header (`p-3.5 border-b border-slate-100`):** breadcrumb `Ártemis Chat ›`, título `Recrutamento Auditável` (`text-sm font-semibold`) e badge pill **`Fail-Closed`** (`bg-blue-50 text-blue-700 border-blue-100 text-[10px]` com dot `bg-blue-600`).
  2. **Sub-header da Thread (`bg-slate-50/50 border-b border-slate-100`):** avatar circular azul `Á` + `Ártemis Chat`; atalhos `Paperclip` (upload PDF / CSV) e `Play` (ação rápida de análise de CV ou nova sessão).
  3. **Lista de Mensagens (`overflow-y-auto p-4 space-y-4`):**
     - Aviso inicial `Ambiente Auditável Ativo` (`bg-slate-50 border-slate-200/80 rounded-xl p-3 text-xs`) mencionando `audit_logs` (Append-only) e redação automática de PII.
     - Cards de PDF anexados (`w-64 bg-white border-slate-200 rounded-xl p-3 shadow-sm`, ícone `FileText` em caixa `bg-red-50 text-red-500`).
     - Mensagens do usuário em bolha escura alinhada à direita (`bg-slate-900 text-white rounded-xl rounded-tr-sm px-3 py-2 text-xs max-w-[85%]`).
     - Tool calls / mensagens da Ártemis em cards claros (`bg-blue-50/70 border-blue-200/80 rounded-xl p-3 text-xs`) com ícone `Cpu`, nome da tool em `font-mono text-[10px]` e botões de ação (`Ver Match`, `Registrar`).
  4. **Composer (`p-3 border-t border-slate-200 bg-white`):** caixa `bg-slate-50 border-slate-200 rounded-xl p-2 focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-100`, ações à esquerda (`Paperclip`, `Sparkles`, `ShieldCheck`) e botão circular azul de envio (`w-7 h-7 rounded-full bg-blue-600 text-white`) à direita — ou botão de `stop()` durante streaming (`status === 'streaming' || status === 'submitted'`).

### AC-05 — View `chat`: Canvas de Execução em Tempo Real (centro)
- *When* `mainView === 'chat'` em telas `md+`, *the* área central *shall* exibir:
  - **Sub-header (`h-11 bg-white/80 backdrop-blur border-b border-slate-200/80`):** ícone `Activity`, label `Execução em Tempo Real`, separador `|`, badges mono para as tools executadas (ex.: `document_search`, `talent_register_from_document` — em cinza quando idle, azul quando ativa, emerald quando concluída) e botão `Replay Fluxo` / `Limpar`.
  - **Estado `idle`:** logo infinito SVG grande (`w-36 h-20`, `stroke-width="10"`) com halo `bg-blue-400/20 blur-2xl animate-pulse-ring`, título `Recrutamento Auditável Pronto`, texto explicativo curto e CTA azul `Simular Análise Auditável` (ou `Iniciar Análise`).
  - **Estado `active`:** card branco central (`max-w-lg rounded-2xl border-slate-200 shadow-sm`), header `bg-slate-50/70` com dot emerald + selo `PII Redacted`, avatar com iniciais, nome/cargo/localização, botão `Match XX% ›` abrindo `MatchExplainDrawer`, grid 2 colunas (`CPF (Cofre AES-256-GCM)` mascarado + `Experiência Validada`), chips de skills arredondados (`rounded-full bg-blue-50 text-blue-700 border-blue-100 text-[11px]`), e rodapé com botões `Ver Match Explicável` (secundário) e `Registrar Candidato` (primário `#1d63ed`, dispara `ConfirmHumanModal`).

### AC-06 — View `constellation`: `ContextualConstellation`
- *When* `mainView === 'constellation'`, *the* área central *shall* exibir:
  - Header branco (`border-b border-slate-200`) com título `ContextualConstellation · Constelação Contextual`, subtítulo e 2 chips de legenda (`Nó Desconectado (Órfão)` em amber, `Alta Afinidade` em blue).
  - Área de grafo sobre fundo `#f8fafc` com dot-grid sutil (`#cbd5e1`).
  - **Card flutuante no canto inferior esquerdo** (`bottom-6 left-6 bg-white/95 backdrop-blur rounded-xl shadow-lg w-64 p-3.5`) exibindo o nó selecionado (avatar, título, subtítulo, score emerald e botão `Abrir MatchExplainDrawer`).
  - **Controles de zoom no canto inferior direito** (`bottom-6 right-6 bg-white border-slate-200 rounded-lg p-1 shadow-sm`) com `ZoomIn`, `ZoomOut` e `Maximize2` (centralizar).
  - Dados consumidos da API real `/api/constellation` via `ContextualConstellation.tsx`.

### AC-07 — View `board`: `ProcessBoard` (Kanban + Drag-and-Drop)
- *When* `mainView === 'board'`, *the* área central *shall* exibir:
  - Header branco com título `ProcessBoard · Pipeline de Talentos`, subtítulo e botões `Importar CSV` (`blue-50`) e `Explicabilidade LGPD` (`white` com `ShieldCheck` emerald).
  - Colunas horizontais com `overflow-x-auto p-4 gap-4 min-w-[820px]`, fundo `bg-slate-100/80 rounded-xl border-slate-200/80 p-2.5` (e coluna de bloqueio/alerta PII em `bg-red-50/60 border-red-200/80`).
  - Cada coluna *shall* exibir contador pill em branco (`col-count`), aceitar **drag-and-drop** com highlight `ring-2 ring-blue-400 bg-blue-50/70`, atualizar contadores ao soltar e disparar toast + persistência real via `/api/processes/[processId]`.
  - Cada card (`bg-white p-3 rounded-lg border-slate-200 shadow-sm hover:border-blue-400`) *shall* exibir nome, badge de match (emerald/blue), cargo e link/chip de origem (`CV PDF`, `CSV Import`, `pii_blocked`, `Auditado`).

### AC-08 — View `architecture`: Arquitetura em Camadas
- *When* `mainView === 'architecture'`, *the* área central (`overflow-y-auto p-6 bg-[#f8fafc]`) *shall* exibir container `max-w-4xl mx-auto space-y-5` com 3 cards brancos `rounded-2xl border-slate-200 p-5 shadow-sm`:
  1. **Camada 1 — Interface (React 19 · 100dvh):** badge azul `UI/UX`, grid `2→4` colunas (`Ártemis Chat`, `HR Console`, `ContextualConstellation`, `MatchExplainDrawer`).
  2. **Camada 2 — Fronteira & Segurança:** badge emerald `Zero Trust`, grid `1→3` colunas: card escuro `bg-slate-900 text-white` (`FAIL-CLOSED` / `HMAC-SHA256`), card azul (`Cofre AES-256-GCM` / `Criptografia de PII`), card amber (`Circuit Breaker` / `Moderação · 5 falhas / 30s`).
  3. **Camada 3 — Persistência & Infraestrutura:** badge slate `Append-Only`, grid `1→3` colunas: `MongoDB 7` (`audit_logs · Redação de PII`), `GridFS` (`documentos.pdf`), `Redis 7` (`One-Time Lock`).

### AC-09 — Right `HR Console` Sidebar (`w-[280px] sm:w-[300px]`)
- *When* `isHrConsoleOpen === true`, *the* `<aside>` direito *shall* renderizar:
  - Header com título `HR Console`, botão `RefreshCw` e botão `X` (fechar).
  - Input de busca `Buscar de tools...` filtrando em tempo real o grid 3x2.
  - 4 abas com underline ativo `border-b-2 border-blue-600 text-blue-600`: `Detalhes`, `Triagem`, `Constelação`, `Match`.
  - **Aba `Detalhes`:** grid `grid-cols-3 gap-2` com 6 botões quadrados arredondados (`Listar Documentos`, `Match Explicável`, `Importar CSV`, `Gerenciar Grafo`, `Audit Logs`, `One-Time Lock`) + widget `Status de Segurança` (`Fail-Closed Gate`, `Cofre AES-256-GCM`, `Redis One-Time Lock`, status de `/api/health`).
  - **Aba `Triagem`:** resumo numérico por etapa do pipeline (contagens reais de `/api/processes`) + botão `Abrir ProcessBoard Completo`.
  - **Aba `Constelação`:** resumo de nós conectados/órfãos + chips de skills + botão `Explorar Grafo Interativo`.
  - **Aba `Match`:** destaque do candidato selecionado (`XX/100`, `Explicabilidade LGPD · Art. 20`) + botão `Abrir MatchExplainDrawer`.

### AC-10 — `ConfirmHumanModal`, `ImportWizardModal` e `MatchExplainDrawer`
- **`ConfirmHumanModal`:** overlay `bg-slate-900/40 backdrop-blur-[2px] z-50`, card `max-w-sm rounded-2xl p-6 text-center`, ícone `UserCheck` em círculo `w-12 h-12 bg-blue-50 text-blue-600`, título `Confirmação Humana Obrigatória`, descrição mencionando `audit_logs` e `Redis One-Time Lock`, botões empilhados `Confirmar` (azul `#1d63ed`) e `Cancelar` (branco com borda).
- **`ImportWizardModal`:** card `max-w-2xl rounded-2xl overflow-hidden`, header `bg-slate-50/70`, tabela com colunas `Status`, `Candidato`, `Validação / Regra`, `Ação`, destaque de linha bloqueada em `bg-red-50/70` com badge `pii_blocked` (`bg-red-100 text-red-700 font-mono text-[10px]`), e rodapé com resumo + `Cancelar` / `Confirmar`.
- **`MatchExplainDrawer`:** drawer fixo à direita `inset-y-0 right-0 max-w-sm bg-white border-l border-slate-200 shadow-2xl z-50`, header com subtítulo mono da versão do motor (ex.: `ats-explain-v1`), barras de progresso coloridas para cada fator de peso (`35%`, `25%`, `15%`, `15%`, `10%`), card final `bg-blue-50/70 border-blue-200` com `Score Final` grande (`text-3xl font-bold`) + selo `Explicabilidade LGPD · Art. 20`, e botão `Avançar Candidato`.
- Todos os overlays *shall* fechar ao pressionar `Escape` ou clicar no backdrop.

### AC-11 — Toast Notification & Estados de Carregamento/Erro
- *When* uma ação for concluída, movida no Kanban ou bloquear PII, *the* UI *shall* exibir um toast flutuante (`bottom-5 right-5 z-[60] bg-slate-900 text-white px-4 py-2.5 rounded-xl shadow-lg text-xs font-medium`) com ícone `CheckCircle2` (`text-emerald-400`) que auto-fecha em `3200ms`.
- *When* qualquer API retornar erro ou estiver carregando, *the* componente *shall* exibir estado visual limpo (skeleton/spinner sutil ou toast de erro) sem quebrar o layout `100dvh`.

### AC-12 — Qualidade, Build e Paridade Visual
- *When* `npm run typecheck && npm test && npm run build` forem executados em `docflow-next`, *the* projeto *shall* passar sem erros de TypeScript, regressões de testes ou quebra de build Next.js.
- *When* inspecionado em `1440×900`, `1280×720`, `768×1024` e `390×844`, *the* layout *shall* manter zero overflow horizontal inesperado na página raiz (`body`), respeitando os breakpoints (`md`, `lg`) do protótipo.
