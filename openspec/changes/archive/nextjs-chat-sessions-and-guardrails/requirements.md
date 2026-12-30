# Requirements — `nextjs-chat-sessions-and-guardrails`

## Escopo
- **IN:**
  - Route Handlers Next.js em `app/api/chat/**` (`stream`, `chat`, `sessions`, `resume`, `turn`, `documents`).
  - Sessão curta e lock de turno no Redis (`SET NX`, TTL configurável).
  - Memória de longo prazo (LTM) no MongoDB (`conversations`, `messages`, `match_results`, `job_context`).
  - Guardrails de entrada (`guardrail_in`), saída (`guardrail_out` com *grounding* de `TAL_*` e mascaramento de PII) e confirmação humana para `job_open`/`job_close`.
- **OUT:**
  - Componentes visuais da página principal (cobertos pela change `nextjs-artemis-ui-and-cutover`).

## Acceptance Criteria (EARS)

- **AC-01:** *When* `POST /api/chat/stream` receber uma mensagem, *the* Route Handler *shall* adquirir lock `SET NX` no Redis para `session_id` (retornando erro `busy` se já ocupado) e executar `guardrail_in` + `moderate(..., stage="input")` **antes** de acionar o `ToolLoopAgent`.
- **AC-02:** *When* o `guardrail_in` ou a moderação detectar pedido de PII ou *prompt injection*, *the* stream *shall* emitir `data-moderation` (`action: 'block'`) e encerrar sem invocar o LLM.
- **AC-03:** *When* o `ToolLoopAgent` executar tools MCP, *the* hook `onStepFinish` *shall* registrar todos os `TAL_*` observados em `seenTalentIds` e, na saída, remover qualquer candidato não observado (`filter_ungrounded`) e mascarar PII residual antes de emitir `data-shortlist`.
- **AC-04:** *When* o agente tentar invocar `job_open` ou `job_close` sem confirmação explícita, *the* fluxo *shall* solicitar confirmação ao MR.ROBOT antes de efetuar a mutação na API.
- **AC-05:** *When* um turno concluir (`onFinish`) ou for cancelado via `DELETE /api/chat/[sessionId]/turn`, *the* handler *shall* liberar o lock Redis e (em caso de conclusão) persistir mensagens e `match_results` no MongoDB (ou modo in-memory se `DOCFLOW_MEMORY_STUB=1`).
- **AC-06:** *When* `POST /api/chat/[sessionId]/documents` receber um PDF (máx `CHAT_PDF_MAX_BYTES`), *the* handler *shall* extrair texto, moderar o conteúdo, encaminhar ao `docflow-backend` (`POST /api/documents`) e emitir eventos `data-document` (`document_received`, `document_indexed` ou `document_error`).
