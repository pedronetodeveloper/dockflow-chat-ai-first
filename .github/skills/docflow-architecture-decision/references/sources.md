# Architecture References

Review date: 2026-12-19

## Project Authority

- `ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md`
- `INTEGRACOES_BASE_TALENTOS.md`
- `ROADMAP_ECOSSISTEMA_INTELIGENTE.md`
- `docflow-next/package.json` and `docflow-next/tsconfig.json`
- installed Next.js documentation under `docflow-next/node_modules/next/dist/docs/`

## Official Technology References

- Next.js App Router: https://nextjs.org/docs/app
- Next.js API/reference index: https://nextjs.org/docs/app/api-reference
- React reference: https://react.dev/reference/react
- TypeScript Handbook: https://www.typescriptlang.org/docs/handbook/intro.html
- AI SDK documentation: https://ai-sdk.dev/docs
- AI SDK tools: https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling
- Vercel AI Gateway: https://vercel.com/docs/ai-gateway
- MCP specification: https://modelcontextprotocol.io/specification/2025-11-25

## Interpretation Rules

- Installed docs/types override memory.
- Official versioned docs override general blog advice.
- AI SDK documentation currently distinguishes full-control local tools from dynamic MCP tools; prefer local TypeScript tools for internal production actions unless an external protocol boundary is required.
- Re-check links and version assumptions when package majors or deployment infrastructure change.
