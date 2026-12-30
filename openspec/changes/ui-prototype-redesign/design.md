# Design — `ui-prototype-redesign`

## 1. Diagnóstico do Estado Atual vs Protótipo

| Item | Estado Atual (`docflow-next`) | Alvo (Protótipo HTML) | Ação |
|---|---|---|---|
| **CSS / Utility Framework** | Vanilla CSS (`globals.css`, 2017 linhas) | Tailwind CSS classes | Instalar `tailwindcss`, `@tailwindcss/postcss` e `postcss` (Tailwind v4) |
| **Iconografia** | SVGs manuais espalhados | **Lucide Icons** | Instalar `lucide-react` |
| **Fonte `Inter`** | Fallback de sistema (`--font`) | `Inter` (`300`–`700`) | Carregar via `next/font/google` em `src/app/layout.tsx` |
| **Altura do Header** | `72px` com gradiente radial no `body` | `56px` (`h-14`), `#ffffff` plano, `body` `#f4f6f9` | Reescrever shell no `globals.css` / layout |
| **Navegação** | Layout único split | Left Slim Rail (`w-12`) + Top View Switcher (`lg+`) + Right HR Console (`280–300px`) | Criar componentes de layout dedicados |
| **Logo** | Wordmark/texto simples | Infinity SVG (`#1d63ed`) | Criar `src/components/ui/DocFlowLogo.tsx` |

> **Coexistência CSS (Tailwind v4 + legado):** colocar os estilos legados ainda usados por drawers/modais internos dentro de `@layer base` ou migrá-los progressivamente para classes Tailwind no mesmo PR de cada componente, garantindo que o reset do Tailwind não quebre `ProcessBoard`, `ImportWizardModal` ou `ContextualConstellation` durante o desenvolvimento.

---

## 2. Design Tokens & Ativos Exatos

### 2.1 Paleta de Cores
```css
@theme inline {
  --color-docflow-blue: #1d63ed;
  --color-page-bg: #f4f6f9;
  --color-canvas-bg: #f8fafc;
  --color-surface: #ffffff;
  --color-border-default: #e2e8f0; /* slate-200 */
  --color-ink-primary: #1e293b;    /* slate-800 */
  --color-ink-strong: #0f172a;     /* slate-900 */
  --font-sans: var(--font-inter), "Inter", sans-serif;
}
```

### 2.2 Animações & Scrollbar
```css
::-webkit-scrollbar { width: 6px; height: 6px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 9999px; }
::-webkit-scrollbar-thumb:hover { background: #94a3b8; }

@keyframes pulse-ring {
  0% { transform: scale(0.95); opacity: 0.7; }
  50% { transform: scale(1.1); opacity: 0.3; }
  100% { transform: scale(0.95); opacity: 0.7; }
}
.animate-pulse-ring {
  animation: pulse-ring 2.5s cubic-bezier(0.4, 0, 0.6, 1) infinite;
}

@keyframes fadeIn {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
}
.fade-in { animation: fadeIn 0.25s ease-out forwards; }
```

### 2.3 Logo Infinity SVG (`DocFlowLogo.tsx`)
```tsx
// Header: className="w-8 h-5" strokeWidth={5.5}
// Canvas Idle: className="w-36 h-20" strokeWidth={10}
<svg viewBox="0 0 64 32" fill="none" xmlns="http://www.w3.org/2000/svg" className={className}>
  <path
    d="M16 6C10.4772 6 6 10.4772 6 16C6 21.5228 10.4772 26 16 26C22.5 26 26.5 19.5 32 16C37.5 12.5 41.5 6 48 6C53.5228 6 58 10.4772 58 16C58 21.5228 53.5228 26 48 26C41.5 26 37.5 19.5 32 16C26.5 12.5 22.5 6 16 6Z"
    stroke="#1d63ed"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
  />
</svg>
```

---

## 3. Arquitetura de Componentes (`docflow-next/src/components/`)

```text
src/components/
├── ui/
│   ├── DocFlowLogo.tsx              # SVG infinito reutilizável (header + canvas idle)
│   └── Toast.tsx                    # Notificação flutuante bottom-right (3.2s auto-dismiss)
├── layout/
│   ├── DocFlowShell.tsx             # Orquestrador de estado UI (mainView, hrConsoleOpen, modais, toast, ⌘K)
│   ├── TopNavBar.tsx                # Header h-14 (marca, busca ⌘K, view switcher, ações, avatar)
│   ├── LeftIconRail.tsx             # Barra lateral esquerda w-12
│   └── HrConsolePanel.tsx           # Sidebar direita w-[280px] sm:w-[300px] com 4 abas & busca de tools
├── views/
│   ├── ChatWorkspaceView.tsx        # Split: Ártemis Chat (360-400px) + Execution Canvas (flex-1)
│   └── ArchitectureView.tsx         # 3 camadas (Interface, Fronteira & Segurança, Persistência)
├── ConfirmHumanModal.tsx            # Modal "Confirmação Humana Obrigatória"
├── ContextualConstellation.tsx      # [restyle] tema claro + node card + controles de zoom
├── ProcessBoard.tsx                 # [restyle] Kanban claro + drag-and-drop + contadores + PII col
├── ImportWizardModal.tsx            # [restyle] tabela de validação PII + footer Confirmar/Cancelar
└── MatchExplainDrawer.tsx           # [restyle] barras de fatores + score final + selo LGPD Art. 20
```

---

## 4. Mapeamento de Dados Reais (Sem Mocks em Produção)

| Região / Componente | Fonte de Dados / Endpoint Real |
|---|---|
| `ChatWorkspaceView` (mensagens) | `useChat` + `DefaultChatTransport({ api: '/api/chat/stream' })` |
| `ChatWorkspaceView` (upload PDF) | `POST /api/chat/[sessionId]/documents` |
| `ChatWorkspaceView` (canvas ativo) | Última tool executada / `data-shortlist` / candidato selecionado |
| `ConfirmHumanModal` | `POST /api/chat/[sessionId]/confirmation/[confirmationId]` |
| `ContextualConstellation` | `GET /api/constellation` |
| `ProcessBoard` (colunas + DnD) | `GET /api/processes` + `PATCH /api/processes/[processId]` |
| `MatchExplainDrawer` | `GET /api/jobs/[jobId]/matches/explain/[talentId]` |
| `ImportWizardModal` | `POST/GET /api/integrations/[integrationId]/imports/...` |
| `TopNavBar` (notificações) | `GET /api/notifications` |
| `HrConsolePanel` (`Status de Segurança`) | `GET /api/health` |
| `ArchitectureView` | Cards descritivos + badge de saúde vindo de `GET /api/health` |

---

## 5. Breakpoints & Matriz de Responsividade

| Viewport | TopBar Search | View Switcher | Left Rail | Chat Canvas | HR Console |
|---|---|---|---|---|---|
| `1440×900` (Desktop) | Visível | Visível | Visível (`w-12`) | Visível | Aberto (`w-[300px]`) |
| `1280×720` (Laptop) | Visível | Visível | Visível (`w-12`) | Visível | Aberto (`w-[280px]`) |
| `768×1024` (Tablet) | Visível | Oculto (usa Rail) | Visível (`w-12`) | Visível | Toggleável |
| `390×844` (Mobile) | Oculto | Oculto (usa Rail) | Visível (`w-12`) | Oculto (foca Chat) | Toggleável (drawer) |

---

## 6. Especificação de Interações Chave
1. **Atalho `⌘K` / `Ctrl+K`:** listener global em `DocFlowShell.tsx` foca o input de busca global da `TopNavBar`.
2. **Tecla `Escape`:** fecha o overlay mais recente aberto (`ConfirmHumanModal`, `ImportWizardModal` ou `MatchExplainDrawer`).
3. **Drag-and-Drop no `ProcessBoard`:** ao arrastar card entre colunas, aplicar `opacity-50 scale-95 ring-2 ring-blue-400` no card e `ring-2 ring-blue-400 bg-blue-50/70` na coluna alvo; atualizar contadores imediatamente (otimista) e reverter em caso de erro da API com toast explicativo.
4. **Streaming / Abort no Chat:** durante `status === 'streaming' || status === 'submitted'`, o botão de envio vira `Square` (stop), chamando `stop()` do `useChat` e `DELETE /api/chat/[sessionId]/turn`.
5. **Filtro de Tools no `HR Console`:** filtro case-insensitive em tempo real sobre os 6 atalhos do grid 3x2.
