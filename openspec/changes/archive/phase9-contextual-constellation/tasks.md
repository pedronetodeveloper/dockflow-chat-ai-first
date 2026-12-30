# Tasks — `phase9-contextual-constellation`

All implementation tasks (`S1`–`S5`) are scoped strictly to **Fase 9 — Constelação contextual** (`P2`, zero new npm dependencies, zero DB migrations, zero LLM calls, zero continuous animations on `<table>`).

## Ordered Implementation Checklist

- [x] **S0 — Scope & Pragmatic Decisions Authorization (`D1`–`D5`) — Authorized 2026-12-23**
  - [x] Human maintainer authorized planning and implementation of Fase 9 (`"planeje e implemente a fase 9"` on `2026-12-23`).
  - [x] Pragmatic defaults documented in [requirements.md](./requirements.md): `D1` (single read-only `GET /api/constellation`), `D2` (`min_score` default `70`, range `50..90`), `D3` (`STALE_DAYS = 14`, `NEW_DAYS = 7`, env-configurable & clamped), `D4` (`compact`/`balanced`/`expanded` density caps), `D5` (`.ctx-constellation-*` CSS namespace + global `shortlisted` disclaimer).

- [x] **S1 — Pure Contracts, Deterministic Graph Builder & Layout Engine (Batch 1)**
  - [x] Create `docflow-next/src/lib/constellation/schemas.ts`: strict Zod contracts (zero `company_id`, `summary`, `source_talent_id`, or raw PII), `CONSTELLATION_VIEWBOX`, `DENSITY_LIMITS`, env clamp helpers (`getStaleThresholdDays`, `getNewThresholdDays`, `getMaxConstellationJobs`), `ConstellationNotFoundError` (`404`), and `ConstellationValidationError` (`422`).
  - [x] Create `docflow-next/src/lib/constellation/graph.ts`: pure deterministic `buildConstellationSnapshot` with injectable `now`, glow intensity, honest `is_new`/`stale_reasons`, density retention of focused IDs, `strong_match`/`pipeline`/`shortlist` edge generation, `maskText` projection, and final `ConstellationSnapshotSchema.parse(...)`.
  - [x] Create `docflow-next/src/lib/constellation/layout.ts`: pure deterministic SSR-safe `computeConstellationLayout` covering `overview`, `job`, and `talent` focus modes plus 3 collision-avoidance passes inside `[48, 912] × [48, 512]`.

- [x] **S2 — Server Loader & Read-Only API Route (Batch 2)**
  - [x] Create `docflow-next/src/lib/constellation/service.ts` loading tenant-scoped `jobs`, `talents`, `processes`, `match_rankings` (falling back to live computation when unpersisted), `talent_external_identities.created_at/updated_at`, and optional `audit_logs` `talent.created` timestamp projections — zero migrations, zero writes, zero LLM calls.
  - [x] Create `docflow-next/src/app/api/constellation/route.ts` (`GET` only) enforcing `requireRequestContext` (`401`), strict `ConstellationFilterSchema` (`422`), uniform tenant `404` on unknown focused `job_id`/`talent_id`, and `Cache-Control: no-store`.

- [x] **S3 — Accessible UI Component & Workspace Wiring (Batch 3)**
  - [x] Create `docflow-next/src/components/ContextualConstellation.tsx` using `.ctx-constellation-*` CSS namespace, inline SVG `960 × 560`, filter & density toolbar, global `shortlisted` disclaimer, detail panel, loading/empty/error/`AbortController` states, `prefers-reduced-motion: reduce` support, and mobile list/table fallback (`<= 760px`) with zero continuous `<table>` animations.
  - [x] Wire `ContextualConstellation` into `docflow-next/src/app/page.tsx` and styles in `docflow-next/src/app/globals.css`.

- [x] **S4 — Focused Tests & E2E Spec (Batch 4)**
  - [x] Add unit tests for `graph.ts` and `layout.ts` (determinism, zero PII/field leaks, honest `is_new` and `stale_reasons`, density caps retaining focused IDs, `strong_match`/`pipeline`/`shortlist` rules, collision bounds, zero `NaN`/`Infinity`).
  - [x] Add API tests for `GET /api/constellation` (`401`, `422`, uniform cross-tenant `404`, strict schema output, read-only behavior).
  - [x] Add Playwright E2E spec `docflow-next/e2e/constellation.spec.ts` covering overview → job focus → talent focus reorganization, filters/density, reduced-motion check, and mobile fallback (`<= 760px`).

- [x] **S5 — Independent Review & Roadmap Closure — Closed 2026-12-24**
  - [x] Complete `DocFlow Reviewer` review (correctness, security/PII, reduced motion, zero extra deps/migrations/LLM) — verdict: **`APPROVE WITH FOLLOW-UPS`** (`2026-12-23`).
  - [x] Run human validation commands below and record evidence (`2026-12-23`).
  - [ ] Optional residual (non-blocking): live Compose `rs0` smoke test of `GET /api/constellation` (not run).
  - [x] After human sign-off (`"pode fechar a fase 9"`, `2026-12-24`), mark Fase 9 complete in [ROADMAP_ECOSSISTEMA_INTELIGENTE.md](../../../ROADMAP_ECOSSISTEMA_INTELIGENTE.md); keep Fase 5 as the next canonical roadmap phase.
  - [ ] Physical archive move to `openspec/changes/archive/phase9-contextual-constellation/`: authorized, but pending a file-move-capable editor/tooling path; the source directory remains intact and nothing was deleted.

## Validation Evidence (`2026-12-23`)

- `DocFlow Reviewer` verdict: **`APPROVE WITH FOLLOW-UPS`** (`2026-12-23`)
- From `docflow-next/`:
  - `npm run typecheck`: **exit 0**
  - `npm test`: **exit 0** (**29/29 arquivos, 285/285 testes passaram** em `2.63s`)
  - `npm run build`: **exit 0** (Next.js `16.5.1` Turbopack, `19/19` páginas estáticas, `/api/constellation` dinâmico)
  - `npm run test:e2e`: **exit 0** (**11/11 testes passaram** em `19.4s` na porta isolada `:5174` — `chat`, `import`, `match`, `pipeline`, `constellation`)

### Optional Follow-Ups

- **Low (optional):** In stub mode, `loadTalentFreshness` reads `ecosystemStore.externalIdentities` conservatively without querying in-memory `talent.created` audit events (production MongoDB branch merges both).

## Human-Run Validation Commands

From `docflow-next/`:

```bash
npm run typecheck
npm test
npm run build
npm run test:e2e
```
