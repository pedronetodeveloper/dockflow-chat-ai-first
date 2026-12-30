# Requirements — `ts-moderation-and-pdf`

## Escopo
- **IN:**
  - Port integral do pacote Python `moderation/` para TypeScript em `src/lib/moderation/`.
  - Suporte aos provedores `regex`, `stub` e `bedrock` (AWS Bedrock Guardrails via `@aws-sdk/client-bedrock-runtime`).
  - *Circuit breaker*, timeouts configuráveis e políticas `fail_closed` / `fail_open`.
  - Extração de texto de PDF em Node.js substituindo `pypdf`.
  - Auditoria de moderação no MongoDB com índice TTL.
- **OUT:**
  - Provedor `open` (modelo local Python/HuggingFace) — caso necessário futuramente, ficará em change dedicada.

## Acceptance Criteria (EARS)

- **AC-01:** *When* `moderate(text, { stage, locale })` for chamado, *the* módulo *shall* retornar `ModerationDecision` com `action ∈ {block, redact, flag, allow}`, `category`, `stage` e `code` (`moderation_injection`, `moderation_pii`, `moderation_toxicity`, `moderation_leak`, `moderation_ungrounded`, `moderation_policy`, `moderation_unavailable`).
- **AC-02:** *When* `DOCFLOW_MODERATION_PROVIDER=regex` (default) ou `stub` estiver configurado, *the* moderação *shall* executar localmente sem chamadas de rede, detectando PII brasileiro (CPF, telefone, e-mail) e padrões de *prompt injection*.
- **AC-03:** *When* `DOCFLOW_MODERATION_PROVIDER=bedrock` falhar ou exceder timeout (`800ms` entrada / `1200ms` saída) ou atingir 5 falhas em 30s no *circuit breaker*, *the* módulo *shall* aplicar fallback para `regex` (mantendo `fail_closed` para PII/injection e `fail_open` para toxicidade).
- **AC-04:** *When* um arquivo PDF for submetido para extração, *the* `extractPdfText(buffer)` *shall* extrair o texto em Node.js e falhar com código `pdf_no_text_layer` caso não haja camada de texto legível.
- **AC-05:** *When* uma decisão de moderação for emitida fora do modo stub, *the* serviço de auditoria *shall* persistir o evento no MongoDB com TTL de `DOCFLOW_MODERATION_TTL_DAYS` (default 90 dias) sem logar valores de credenciais nem PII bruto.
