# Design — `ts-moderation-and-pdf`

## Estrutura Proposta (`docflow-next/src/lib/moderation/`)

```text
src/lib/moderation/
├── index.ts          # moderate(), maskPii()
├── config.ts         # DOCFLOW_MODERATION_PROVIDER, timeouts, thresholds, CB
├── decision.ts       # tipos ModerationAction, ModerationDecision, ModerationCode
├── circuit.ts        # CircuitBreaker (5 falhas / 30s)
├── pdfText.ts        # extractPdfText(buffer) usando unpdf / pdf-parse
├── audit.ts          # persistência MongoDB com TTL index (90d)
└── backends/
    ├── regex.ts      # port de moderation/text.py (CPF, telefone, email, injection)
    ├── stub.ts       # herda DOCFLOW_LLM_STUB / DOCFLOW_MODERATION_STUB
    └── bedrock.ts    # @aws-sdk/client-bedrock-runtime (ApplyGuardrailCommand)
```

## Decisões Técnicas
- **Paridade de Regras:** portar exatamente os padrões regex e limiares (`TOXICITY_BLOCK=0.85`, `TOXICITY_FLAG=0.5`) do pacote `moderation/` atual para garantir compatibilidade com os testes adversariais existentes.
- **Timeouts:** usar `AbortSignal.timeout(ms)` nas chamadas ao Bedrock Runtime.
- **PDF:** usar `unpdf` (ou `pdf-parse`) compatível com Next.js Node.js runtime (`export const runtime = 'nodejs'`).
