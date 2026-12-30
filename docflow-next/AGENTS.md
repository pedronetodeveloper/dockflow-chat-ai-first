# DocFlow `docflow-next` Runtime Instructions

These instructions apply only to the `docflow-next` application and its descendants. They complement, and do not replace, the repository-wide authority in [`.github/copilot-instructions.md`](../.github/copilot-instructions.md).

## Source Of Truth

Before changing product behavior or architecture, read the relevant sections of:

- [Ecosystem specification](../ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md)
- [Talent base integrations](../INTEGRACOES_BASE_TALENTOS.md)
- [Roadmap](../ROADMAP_ECOSSISTEMA_INTELIGENTE.md)

The human maintainer owns scope, priorities, architecture direction, destructive operations, and acceptance. An implementation agent may change only explicitly authorized files and must not silently alter the roadmap or specifications.

## Runtime Architecture

- `docflow-next` is the target Next.js and TypeScript runtime.
- Use Next.js Route Handlers, server modules, React components, shared TypeScript contracts, and existing adapters consistently with the repository architecture.
- Use Zod for untrusted input and server boundaries. Derive shared types from Zod schemas or an established documented TypeScript contract.
- Keep one authoritative persistence layer per domain entity. Do not create browser stores, mock stores, or parallel API stores for the same canonical data.
- Keep persistence, MongoDB, storage, queues, moderation, model providers, and external integrations behind replaceable TypeScript adapters.
- Use Vercel AI SDK for model calls, agents, tools, streaming, and structured output. Use installed package types and local documentation as the version source.
- Use internal TypeScript tools for DocFlow domain actions. MCP is reserved for a genuine external integration boundary.
- Do not add Python, FastAPI, LangGraph, Python MCP, or unrelated frameworks. Treat legacy Python services as temporary cutover references only.

## Implementation Boundary

- Anchor the work in a specific route, component, service, schema, test, specification section, or roadmap phase.
- State one falsifiable local hypothesis and name the cheapest discriminating editor, type, contract, or neighboring-test check.
- Make the smallest coherent reversible edit to the controlling path.
- Preserve unrelated changes, existing patterns, public contracts, and generated output boundaries.
- Do not add dependencies, migrations, frameworks, providers, or public APIs unless explicitly approved in the task handoff.
- Do not modify this file, other customization files, specifications, or the roadmap unless that documentation scope is explicitly authorized.
- Do not use protected attributes in matching or ranking logic.

## Editing And Diagnostics Boundary

- Inspect the owning module, neighboring call sites, Zod schemas, persistence adapters, and focused tests before editing.
- After the first substantive edit, check diagnostics for every touched file before widening scope.
- Repair a local diagnostic defect in the same slice before changing another surface.
- Test-only or editor-only validation is not runtime proof. Report exactly what was or was not executed.
- No terminal commands are permitted unless the agent has an explicit execution-capable role and authorization for that task. The default implementation boundary is editor diagnostics only.
- Do not install dependencies, change lockfiles, run migrations, deploy, start servers, mutate databases, or invoke external systems.

## Security, Privacy, And AI Tool Safety

- Enforce authentication, authorization, tenant isolation, resource ownership, confirmation, audit, and output filtering on the server independently of model output.
- Treat model output, tool arguments, and external integration responses as untrusted.
- Validate tool inputs at runtime with schemas. Keep credentials and private provider configuration server-only.
- Never place PII, secrets, tokens, OAuth values, private keys, protected attributes, or sensitive audit payloads in browser code, prompts, logs, tool results, telemetry, or public responses unless an approved documented control permits the exact purpose.
- Require `DocFlow Trust & Safety` review for PII, secrets, tenancy, authorization design, protected attributes, ranking, hiring/refusal outcomes, retention, export, or irreversible deletion.
- For sensitive mutations, preserve independent confirmation and audit, and keep the operation reversible or recoverable where the handoff requires it.

## Product And Error States

- Ground chat and tool results in authorized data returned by trusted services or repositories.
- Preserve loading, empty, error, cancellation, abort, timeout, denied access, retry, and partial-failure behavior relevant to the changed surface.
- Do not claim a prototype or route stub is implemented product behavior unless the acceptance criteria and authoritative data path are satisfied.
- Keep user-visible errors understandable and avoid exposing internal secrets, PII, stack traces, or infrastructure details.

## Tests And Validation

Add or update the smallest focused tests that cover the changed behavior, including relevant validation, authorization, and failure paths.

The human maintainer or an execution-authorized role may run:

- `npm run typecheck`
- `npm test`
- `npm run build`
- `npm run test:e2e`

Use the narrowest applicable check for the hypothesis. Broaden validation for shared contracts, persistence, authentication, AI tools, or cross-route changes. Never claim a test passed unless actual execution evidence is available.

## Handoff And Output

Return: behavior change, modified files, static diagnostics, pending exact validation commands, assumptions, and blockers or deferred work. Stop and report rather than guessing when scope, authorization, sensitive-risk decisions, or acceptance criteria are missing.

Do not expose chain of thought or hidden reasoning. Report concise conclusions, evidence, alternatives considered only when necessary, risks, and decisions.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
