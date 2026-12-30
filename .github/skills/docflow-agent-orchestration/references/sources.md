# Orchestration References

Review date: 2026-12-19

## Project Governance

- `.github/copilot-instructions.md`
- `.github/agents/`
- the three root DocFlow specification/roadmap documents

## Agent Specialization

- Keep tool permissions minimal for each role.
- Use Product before Architecture when the intended behavior is unclear.
- Use Architecture before Implementation when boundaries or contracts are unclear.
- Use Trust & Safety before sensitive implementation.
- Use AI SDK specialist whenever current SDK API details can materially affect correctness.
- Use Reviewer after the change, not as a substitute for requirements or architecture.

## AI/MCP Reference

- AI SDK documentation: https://ai-sdk.dev/docs
- MCP specification security guidance: https://modelcontextprotocol.io/specification/2025-11-25

Re-check links when major SDK or MCP versions change.
