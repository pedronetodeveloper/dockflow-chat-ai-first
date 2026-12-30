# Tasks — `ui-prototype-redesign`

> Cada task cabe em uma sessão focada e referencia explicitamente seus `AC-xx`. Executar apenas após **LGTM** explícito.

### Fase A — Fundação (Tokens, Fontes, Tailwind v4, Lucide)
- [ ] **T-01** (`AC-01`, `AC-12`): Instalar `tailwindcss`, `@tailwindcss/postcss`, `postcss` e `lucide-react` em `docflow-next/`; criar `postcss.config.mjs`.
- [ ] **T-02** (`AC-01`): Carregar fonte `Inter` (`300`–`700`, `variable: '--font-inter'`) via `next/font/google` em `src/app/layout.tsx` e configurar `@theme inline`, paleta (`#f4f6f9`, `#f8fafc`, `#1d63ed`), scrollbar customizada (`6px`) e animações (`pulse-ring`, `fade-in`) em `src/app/globals.css`.
- [ ] **T-03** (`AC-01`, `AC-11`): Criar `src/components/ui/DocFlowLogo.tsx` (Infinity SVG exato) e `src/components/ui/Toast.tsx` (auto-dismiss `3200ms`, ícone `CheckCircle2`).

### Fase B — App Shell & Navegação
- [ ] **T-04** (`AC-02`): Criar `src/components/layout/TopNavBar.tsx` (`h-14`, logo + badge, busca `⌘K`, view switcher `lg+`, notificações, `Importar CSV`, toggle `HR Console`, avatar).
- [ ] **T-05** (`AC-03`): Criar `src/components/layout/LeftIconRail.tsx` (`w-12`, 5 botões superiores + 2 inferiores com estados ativo/inativo e `title`/`aria-label`).
- [ ] **T-06** (`AC-09`): Criar `src/components/layout/HrConsolePanel.tsx` (`w-[280px] sm:w-[300px]`, busca em tempo real, 4 abas `Detalhes/Triagem/Constelação/Match`, grid 3x2 de tools e widget `Status de Segurança` consumindo `/api/health`).

### Fase C — Views Principais
- [ ] **T-07** (`AC-04`, `AC-05`): Criar `src/components/views/ChatWorkspaceView.tsx` integrando `useChat` (`@ai-sdk/react`) + `DefaultChatTransport` no painel esquerdo (`360–400px`) e o Canvas de Execução em Tempo Real (`idle` com logo animado → `active` com perfil estruturado + PII Redacted) no centro.
- [ ] **T-08** (`AC-08`): Criar `src/components/views/ArchitectureView.tsx` com as 3 camadas do protótipo (Interface, Fronteira & Segurança `FAIL-CLOSED`, Persistência `MongoDB 7` / `GridFS` / `Redis 7`).
- [ ] **T-09** (`AC-06`): Refatorar `src/components/ContextualConstellation.tsx` para o tema claro do protótipo (dot-grid `#cbd5e1`, legendas `Órfão`/`Alta Afinidade`, card flutuante inferior esquerdo e controles de zoom inferior direito).
- [ ] **T-10** (`AC-07`): Refatorar `src/components/ProcessBoard.tsx` para o tema claro do protótipo (colunas `bg-slate-100/80`, coluna PII `bg-red-50/60`, contadores `col-count`, highlight drag-and-drop `ring-blue-400` e toast/persistência em `/api/processes/[processId]`).

### Fase D — Overlays (Modais & Drawer)
- [ ] **T-11** (`AC-10`): Criar `src/components/ConfirmHumanModal.tsx` (overlay blur, ícone `UserCheck`, botões `Confirmar` / `Cancelar`, fechamento por `Esc`/backdrop) ligado a `/api/chat/[sessionId]/confirmation/[confirmationId]`.
- [ ] **T-12** (`AC-10`): Restilizar `src/components/ImportWizardModal.tsx` (tabela `Status/Candidato/Validação/Ação`, linha `pii_blocked` em `bg-red-50/70`) e `src/components/MatchExplainDrawer.tsx` (barras de fatores coloridas, `Score Final` grande, selo `LGPD Art. 20`, botão `Avançar Candidato`).

### Fase E — Integração Final & Verificação
- [ ] **T-13** (`AC-01`–`AC-11`): Criar `src/components/layout/DocFlowShell.tsx` (estado global de views, overlays, toast, atalho `⌘K`/`Ctrl+K` e `Escape`) e plugar em `src/app/page.tsx`.
- [ ] **T-14** (`AC-12`): Validar `npm run typecheck && npm test && npm run build` em `docflow-next/` e conferir visualmente nos 4 viewports (`1440×900`, `1280×720`, `768×1024`, `390×844`) — sem overflow horizontal nem regressões.
