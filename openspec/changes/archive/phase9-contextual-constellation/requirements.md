# Requirements — `phase9-contextual-constellation`

## Objective And Roadmap Alignment

Deliver **Fase 9 — Constelação contextual** (priority **P2**, depends on **Fases 3 e 4** — both complete & verified `2026-12-23`) on top of the active `docflow-next` TypeScript runtime (Next.js 16.5, TypeScript, Zod, MongoDB 7 replica set `rs0`).

This change introduces a deterministic, read-only, tenant-isolated contextual constellation visualization allowing recruiters to identify relationships across jobs, talents, strong ATS matches, global shortlists, active pipeline stages, newly added talent hints, and stale ranking/process signals in seconds — with zero new npm dependencies, zero DB migrations, zero LLM calls, and full `prefers-reduced-motion` and mobile fallback support.

- **Roadmap:** [ROADMAP_ECOSSISTEMA_INTELIGENTE.md](../../../ROADMAP_ECOSSISTEMA_INTELIGENTE.md) — Fase 9 (P2).
- **Product specification:** [ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md](../../../ESPECIFICACAO_ECOSSISTEMA_INTELIGENTE.md).
- **Predecessor context:**
  - Fase 3 (`phase3-explainable-ats-match`, completed `2026-12-23`, archived in [openspec/changes/archive/phase3-explainable-ats-match/](../archive/phase3-explainable-ats-match/)).
  - Fase 4 (`phase4-operational-pipeline`, completed `2026-12-23`, archived in [openspec/changes/archive/phase4-operational-pipeline/](../archive/phase4-operational-pipeline/)).
- **Target runtime:** `docflow-next` (Next.js 16.5, TypeScript, Zod, MongoDB 7 replica set `rs0`).
- **Constraints:** **zero new npm dependencies**; **zero DB migrations**; **zero LLM calls**; **zero continuous animations on `<table>`**; zero Python/FastAPI/LangGraph/Python MCP code.
- **Fail-closed posture:** unauthenticated requests (`401`), invalid query parameters (`422`), cross-tenant or nonexistent focused `job_id`/`talent_id` (`404` uniform), and strict Zod output parsing stripping any unexpected or PII field.

## Scope

**IN (Fase 9 — all 10 roadmap entregas):**

1. **Vagas como nós principais:** Jobs rendered as primary anchor nodes (`kind: 'job'`, larger radius, status/team/seniority/counts, stale indicator).
2. **Talentos como nós secundários:** Talents rendered as secondary orbital nodes (`kind: 'talent'`, masked display name/role/seniority, score, active stage, SLA/unresponsive flags).
3. **Conexões para matches fortes:** Weighted `strong_match` edges for job–talent pairs where `score >= min_score` (default `70`, range `50..90`).
4. **Brilho conforme aderência:** Deterministic `glow_intensity` (`clamp((score - 30) / 70, 0, 1)`) mapped to restrained visual emphasis without neon/glow clutter.
5. **Pulso discreto em novos talentos:** Subtle pulse exclusively on talent nodes with verified `created_at_hint` inside `NEW_DAYS` (default `7`, env-configurable `1..90`), never fabricated when missing.
6. **Reorganização ao selecionar vaga ou talento:** Deterministic SVG layout reorganization across `overview`, `job`-focused (concentric score/pipeline orbits), and `talent`-focused (score-inverse radial placement) modes.
7. **Conexões de shortlist:** Distinct `shortlist` edges linking `talent.shortlisted === true` records to the focused job and/or highest-scoring returned job (max 2 per talent in overview), accompanied by a clear UI disclaimer that `shortlisted` is global on `TalentSchema` rather than per-job (`D5`).
8. **Indicação visual de dados desatualizados:** Honest stale flags and deduplicated `stale_reasons` (`no_ranking_snapshot`, `ranking_older_than_threshold`, `source_newer_than_ranking`, `process_sla_breached`, `process_unresponsive`) on jobs, talents, and edges.
9. **Controle de densidade e filtros:** Strict density presets (`compact`, `balanced`, `expanded`) and filters (`job_id`, `talent_id`, `min_score`, `shortlisted_only`, `include_closed`, `include_stale`) with `meta.truncated` transparency.
10. **Compatibilidade com reduced motion:** All transitions and the subtle new-talent pulse respect `@media (prefers-reduced-motion: reduce)`; zero continuous animations on any `<table>` element; accessible list/table fallback on mobile (`<= 760px`).

**OUT (explicitly excluded):**

- Database schema changes or new MongoDB migrations.
- Third-party graph/layout npm libraries (`d3`, `cytoscape`, `react-flow`, `sigma`, `force-graph`, etc.).
- LLM calls, embeddings, RAG, or AI-generated positioning/summaries (Fase 10).
- Continuous animations on `<table>` elements.
- Write/mutation endpoints on `/api/constellation` (read-only snapshot only).
- Per-job shortlist persistence changes (uses existing global `TalentSchema.shortlisted` with disclaimer).
- Adding fake `created_at` / `updated_at` fields to `TalentSchema` or `JobSchema`.
- Any Python, FastAPI, LangGraph, or Python MCP code.

## Entregas → Acceptance Criteria (EARS)

| Entrega (Fase 9) | AC IDs | Requirement Summary |
| --- | --- | --- |
| 1. Vagas como nós principais | `AC-01`, `AC-02` | Primary job nodes with masked fields, counts, ranking metadata, and center/inner-ring layout. |
| 2. Talentos como nós secundários | `AC-02`, `AC-03` | Secondary talent nodes with masked fields, zero raw PII, scores, and active process stage/SLA. |
| 3. Conexões para matches fortes | `AC-04` | `strong_match` edges emitted for `score >= min_score`; `pipeline` edges preserved even below threshold. |
| 4. Brilho conforme aderência | `AC-05` | Pure deterministic `glow_intensity = clamp((score - 30) / 70, 0, 1)` rounded to 3 decimals. |
| 5. Pulso discreto em novos talentos | `AC-06` | `is_new = true` strictly when verified `created_at_hint` is within `NEW_DAYS` (`1..90`, default `7`). |
| 6. Reorganização ao selecionar vaga ou talento | `AC-07`, `AC-08` | Deterministic `overview`, `job`, and `talent` layouts with 3 collision-avoidance passes and zero `NaN`/`Infinity`. |
| 7. Conexões de shortlist | `AC-09` | `shortlist` edges capped at 2 per talent in overview with explicit global `shortlisted` disclaimer (`D5`). |
| 8. Indicação visual de dados desatualizados | `AC-10` | Honest `stale_reasons` from ranking age, source freshness, and process SLA/unresponsive state. |
| 9. Controle de densidade e filtros | `AC-11`, `AC-12` | `compact`/`balanced`/`expanded` caps preserving focused IDs, `meta.truncated`, and `min_score` `50..90` (`D2`, `D4`). |
| 10. Compatibilidade com reduced motion | `AC-13`, `AC-14` | Full `prefers-reduced-motion: reduce` parity, zero continuous `<table>` animations, mobile fallback (`<= 760px`). |
| Cross-cutting security & contract integrity | `AC-15`, `AC-16` | Auth/tenant isolation (`401`/`404` uniform), strict Zod stripping of `company_id`/`summary`/`source_talent_id`/PII, zero new deps/migrations/LLM. |

### Detailed EARS Criteria

- **AC-01 (Primary Job Nodes):** *When* the constellation snapshot is built, *each* included job *shall* be represented as a `ConstellationNodeJob` with `kind: 'job'`, masked `title`/`team`, `seniority`, `status`, `skills_count`, `strong_match_count`, `active_process_count`, ranking provenance (`ranking_version`, `ranking_source`, `ranking_applied_at`), `is_stale`, `stale_reasons`, and `glow_intensity`.
- **AC-02 (Deterministic Graph Contract):** *Given* identical input arrays, maps, `filters`, `now`, and thresholds, *the* `buildConstellationSnapshot` function *shall* return byte-for-byte identical ordering and values with zero DB or network side effects.
- **AC-03 (Secondary Talent Nodes & Zero PII):** *When* talent nodes are projected, *the* output *shall* include only masked `display_name`/`role`, `seniority`, `shortlisted`, scores, stage/SLA hints, and freshness flags — strictly omitting `company_id`, `summary`, `source_talent_id`, email, CPF, and phone.
- **AC-04 (`strong_match` & `pipeline` Edges):** *When* `score >= filters.min_score`, *the* builder *shall* emit a `strong_match` edge; *when* a process links a returned job and talent, *the* builder *shall* emit a `pipeline` edge even if `score < filters.min_score`.
- **AC-05 (Glow Intensity Formula):** *When* computing `glow_intensity` from a numeric score, *the* builder *shall* return `round3(clamp((score - 30) / 70, 0, 1))`, and `0` when no score exists.
- **AC-06 (Honest New-Talent Pulse):** *When* evaluating `is_new`, *the* builder *shall* set `is_new: true` strictly if `created_at_hint` is a valid timestamp with `0 <= now - Date.parse(created_at_hint) <= newThresholdDays * 86_400_000`; missing or invalid timestamps *shall* yield `is_new: false`.
- **AC-07 (Mode-Aware Layout Reorganization):** *When* `focus_mode` is `'overview'`, `'job'`, or `'talent'`, *`computeConstellationLayout`* *shall* arrange nodes deterministically within `[48, 912] × [48, 512]` inside viewBox `960 × 560` using concentric/elliptical geometry, pinning the focused entity at `(480, 280)`.
- **AC-08 (Collision Avoidance & Numerical Safety):** *When* computing layout positions, *the* engine *shall* run 3 deterministic collision-avoidance passes, guard zero-distance vectors against division by zero, and never emit `NaN` or `Infinity`.
- **AC-09 (Global Shortlist Edges & Disclaimer — `D5`):** *When* `talent.shortlisted === true`, *the* builder *shall* emit `shortlist` edges to the focused job (if present and returned) and/or highest-scoring returned jobs (max 2 per talent in overview). The UI *shall* display a disclaimer clarifying that shortlist status is global per talent, not job-specific.
- **AC-10 (Stale Detection & Deduplicated Reasons):** *When* ranking snapshot is missing/live-computed, older than `staleThresholdDays` (default `14`), older than a linked talent's `source_updated_at`, or linked to a breached/unresponsive active process, *the* builder *shall* set `is_stale: true` and list deduplicated `stale_reasons` without hiding stale data when `include_stale: true`.
- **AC-11 (Density Caps & Focused Retention — `D4`):** *When* counts exceed `DENSITY_LIMITS[filters.density]` (`compact: 8/24/96`, `balanced: 12/48/160`, `expanded: 20/96/240`), *the* builder *shall* trim deterministically while always retaining focused `job_id`/`talent_id` if present, and set `meta.truncated: true`.
- **AC-12 (Filter Validation — `D2`):** *When* `GET /api/constellation` receives query parameters, *the* server *shall* validate with strict `ConstellationFilterSchema` (`min_score` integer `50..90` default `70`, `density` enum, booleans, optional IDs) and return `422` for invalid values.
- **AC-13 (Reduced Motion & Zero Table Animations):** *When* `prefers-reduced-motion: reduce` is enabled, *all* SVG transitions and new-talent pulse keyframes *shall* be disabled or replaced by static indicators; no `<table>` element *shall* have continuous CSS animation.
- **AC-14 (Responsive Mobile Fallback):** *When* viewport width is `<= 760px`, *the* UI *shall* render a functional, accessible structured list/table summary of jobs, talents, scores, and stale flags alongside quick selection controls.
- **AC-15 (Auth, Tenant Isolation & Uniform `404` — `D1`):** *When* `GET /api/constellation` is called without a valid server-derived `RequestContext`, *the* API *shall* return `401`; *when* a requested focused `job_id` or `talent_id` does not exist or belongs to another `company_id`, *the* API *shall* return `404` uniformly.
- **AC-16 (Strict Read-Only Surface & Zero New Deps):** *The* implementation *shall* expose only `GET /api/constellation`, execute zero mutations, perform zero LLM calls, require zero DB migrations, and introduce zero new npm packages.

## Pragmatic Decisions (`D1`–`D5`)

| ID | Decision | Approved Choice | Rationale |
| --- | --- | --- | --- |
| `D1` | Endpoint topology | Single read-only `GET /api/constellation` returning snapshot + metadata. | Minimizes round-trips and keeps client layout computation pure and instant. |
| `D2` | `min_score` bounds | Default `70`, integer clamped/validated `50..90`. | Focuses graph on meaningful matches while letting recruiters widen or tighten signal. |
| `D3` | Freshness thresholds | `STALE_DAYS = 14` (`DOCFLOW_CONSTELLATION_STALE_DAYS`, clamped `1..365`), `NEW_DAYS = 7` (`DOCFLOW_CONSTELLATION_NEW_DAYS`, clamped `1..90`), `MAX_JOBS = 20` (`DOCFLOW_CONSTELLATION_MAX_JOBS`, clamped `1..50`). | Honest, auditable freshness semantics configurable without code changes. |
| `D4` | Density presets | `compact` (`8/24/96`), `balanced` (`12/48/160`), `expanded` (`20/96/240`) with `meta.truncated`. | Prevents SVG clutter and bounds render cost across desktop/tablet screens. |
| `D5` | CSS namespace & shortlist semantics | Prefix all classes with `.ctx-constellation-*`; show concise global `shortlisted` disclaimer in UI. | Prevents CSS collisions with existing workspace views and avoids misrepresenting global shortlist flags as per-job. |

## Security, PII & Reduced-Motion Guardrails

1. **Strict output allowlist:** `ConstellationSnapshotSchema.parse(...)` (`.strict()` on every object) runs at the boundary of `buildConstellationSnapshot` so `company_id`, `summary`, `source_talent_id`, and any unmodeled fields fail closed.
2. **Text masking:** `title`, `team`, `display_name`, and `role` pass through `maskText` from `@/lib/moderation/backends/regex`.
3. **Tenant isolation:** API resolves `ctx` via `requireRequestContext`, queries only `ctx.company_id` documents, and returns uniform `404` for nonexistent/cross-tenant focused IDs.
4. **No client DB imports:** `src/lib/constellation/{schemas,graph,layout}.ts` import zero MongoDB or Node-only runtime modules so they remain safely reusable in both server routes and React client components.
5. **Accessibility & motion:** Keyboard-focusable SVG nodes with `aria-label` summaries, color-plus-shape/dash differentiation for stale/shortlist/pipeline edges, `prefers-reduced-motion: reduce` override disabling pulse and transitions, zero continuous animations on `<table>`.

## Stop Conditions

Stop implementation immediately and escalate if:
1. A requirement emerges to add a graph/layout npm dependency or LLM call.
2. A requirement emerges to add a DB migration or modify `TalentSchema`/`JobSchema` for fake timestamps.
3. A mutation endpoint is requested on `/api/constellation`.
4. PII (`summary`, `source_talent_id`, email, CPF, phone) or `company_id` is requested in constellation payloads.
