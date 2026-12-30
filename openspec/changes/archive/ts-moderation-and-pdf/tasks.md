# Tasks — `ts-moderation-and-pdf`

- [x] **T-01** (`AC-01`, `AC-02`): Implementar `src/lib/moderation/decision.ts`, `config.ts` e `backends/regex.ts` com detecção de CPF, telefone, e-mail, *prompt injection* e `maskPii()`.
- [x] **T-02** (`AC-01`, `AC-02`): Implementar `backends/stub.ts` respeitando `DOCFLOW_MODERATION_STUB` e fallback de `DOCFLOW_LLM_STUB`.
- [x] **T-03** (`AC-03`): Implementar `circuit.ts` (5 falhas / 30s) e `backends/bedrock.ts` com `@aws-sdk/client-bedrock-runtime`, timeouts (`800ms`/`1200ms`) e fallback automático para `regex`.
- [x] **T-04** (`AC-04`): Implementar `pdfText.ts` para extração de texto de PDF em Node.js retornando erro `pdf_no_text_layer` em PDFs sem texto.
- [x] **T-05** (`AC-05`): Implementar `audit.ts` para gravação assíncrona no MongoDB com índice TTL e criar suíte de testes unitários em `src/__tests__/moderation.test.ts`.
