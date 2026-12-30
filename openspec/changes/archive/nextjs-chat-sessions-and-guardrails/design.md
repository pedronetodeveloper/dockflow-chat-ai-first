# Design — `nextjs-chat-sessions-and-guardrails`

## Rotas Next.js (`src/app/api/chat/`)

```text
src/app/api/chat/
├── stream/route.ts                     # POST: createUIMessageStreamResponse (UIMessage Stream)
├── route.ts                            # POST: fallback JSON (agent.generate)
├── sessions/
│   ├── route.ts                        # GET: lista sessões LTM (cursor, limit, recruiter_id)
│   └── [sessionId]/
│       ├── route.ts                    # GET: mensagens + resumable
│       └── resume/route.ts             # POST: Redis EXPIRE ou reidratação do Mongo (40 msgs / ~12k chars)
├── [sessionId]/
│   ├── turn/route.ts                   # DELETE: aborta AbortController ativo + libera lock Redis
│   └── documents/route.ts              # POST: multipart PDF → extractPdfText → moderate → backend
└── documents/[documentId]/file/route.ts# GET: proxy stream PDF para docflow-backend
```

## Guardrails e Grounding no `createUIMessageStream`
1. **Entrada:** `moderate(lastUserText, { stage: 'input' })` + regras de `guardrail_in` (pedidos de CPF/telefone/e-mail). Se `block`, escreve `{ type: 'data-moderation', data: ... }` no `writer` e retorna.
2. **Durante o Loop:** `onStepFinish` extrai `TAL_\w+` de `toolResults` para `seenTalentIds`. Se uma tool MCP retornar erro `403`, aborta o turno com `refuse_reason: 'api_forbidden'`.
3. **Saída:** `TransformStream` mascara PII nos `text-delta`; `data-shortlist` é filtrado contra `seenTalentIds` antes de ser escrito no `writer`.
4. **Persistência:** `onFinish` grava turno no Redis (TTL) e consolida no MongoDB (`docflow_agent` LTM schema).
