# Tasks — `nextjs-chat-sessions-and-guardrails`

- [x] **T-01** (`AC-01`, `AC-05`): Implementar `src/lib/session/redis.ts` (lock `SET NX`, TTL, cancelamento de turno) e `src/lib/session/ltm.ts` (MongoDB + modo `DOCFLOW_MEMORY_STUB=1`).
- [x] **T-02** (`AC-02`, `AC-03`, `AC-04`): Implementar `src/lib/agent/guardrails.ts` (`guardrailIn`, `extractSeenTalentIds`, `filterUngroundedShortlist`, `maskStreamPii` e confirmação de `job_open`/`job_close`).
- [x] **T-03** (`AC-01`, `AC-02`, `AC-03`, `AC-05`): Implementar `app/api/chat/stream/route.ts` usando `createUIMessageStream` + `createUIMessageStreamResponse` e `app/api/chat/route.ts` (fallback JSON).
- [x] **T-04** (`AC-05`): Implementar rotas de sessão (`sessions/route.ts`, `sessions/[sessionId]/route.ts`, `sessions/[sessionId]/resume/route.ts`) e cancelamento (`[sessionId]/turn/route.ts`).
- [x] **T-05** (`AC-06`): Implementar `[sessionId]/documents/route.ts` (upload + `extractPdfText` + `moderate` + proxy backend) e `documents/[documentId]/file/route.ts`.
- [x] **T-06** (`AC-01`–`AC-06`): Escrever testes de integração/API em `src/__tests__/chatApi.test.ts` cobrindo bloqueio PII, grounding de `TAL_*`, lock `busy`, cancelamento e upload de PDF.
