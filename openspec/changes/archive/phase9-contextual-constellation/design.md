# Design — `phase9-contextual-constellation`

## 1. Verified Field Baseline

Before writing any code, the existing `docflow-next` schemas were verified read-only so Fase 9 makes zero false assumptions about timestamps or per-job flags:

| Domain Entity / Collection | Verified Source | Available Fields Used | Explicitly Absent / Handled Honestly |
| --- | --- | --- | --- |
| `Job` | [docflow-next/src/lib/jobs.ts](../../../docflow-next/src/lib/jobs.ts) | `job_id`, `title`, `team`, `seniority`, `skills`, `location`, `status` | **No `created_at` or `updated_at`** on `JobSchema`. Job staleness relies on `match_rankings.applied_at`, linked `source_updated_at`, and active `process.sla`. |
| `Talent` | [docflow-next/src/lib/talents.ts](../../../docflow-next/src/lib/talents.ts) | `talent_id`, `display_name`, `role`, `seniority`, `skills`, `domains`, `availability`, `location`, `shortlisted`, `match_ats` | **No `created_at` or `updated_at`** on `TalentSchema`. `shortlisted` is **global** (not per-job — disclosed via UI disclaimer `D5`). `summary` is excluded from constellation payloads. |
| `talent_external_identities` | [docflow-next/src/lib/integrations.ts](../../../docflow-next/src/lib/integrations.ts) | `created_at`, `updated_at` (per `company_id`, `talent_id`) | Used to derive `source_updated_at` and fallback `created_at_hint` without leaking `source_talent_id`. |
| `audit_logs` (`talent.created`) | `audit_logs` collection | Timestamp projection for `action: 'talent.created'` | Optional read-only projection to enrich `created_at_hint` when present; missing audit rows never fabricate dates. |
| `match_rankings` | [docflow-next/src/lib/matching/schemas.ts](../../../docflow-next/src/lib/matching/schemas.ts) | `ranking_version`, `applied_at`, item `score`, `confidence.level` | If no persisted snapshot exists, falls back to `ranking_source: 'computed_live'` and flags `no_ranking_snapshot`. |
| `ProcessPublic` | [docflow-next/src/lib/processes.ts](../../../docflow-next/src/lib/processes.ts) | `process_id`, `job_id`, `talent_id`, `stage`, `updated_at`, `sla` (`sla_status`, `is_unresponsive`) | Drives `pipeline` edges and `process_sla_breached` / `process_unresponsive` stale reasons. |

**Zero migrations, zero new collections, zero parallel stores.**

## 2. Module Layout & Dependency Direction

```text
docflow-next/src/lib/constellation/
├── schemas.ts   (pure Zod contracts, constants, env clamp helpers, error classes — NO DB imports)
├── graph.ts     (pure deterministic buildConstellationSnapshot — uses maskText + schemas only)
└── layout.ts    (pure deterministic SSR-safe SVG geometry + collision avoidance — NO Math.random/Date.now)
```

Follow-up batches add:
- Server loader / service reading scoped `jobs`, `talents`, `processes`, `match_rankings`, `talent_external_identities`, and optional `audit_logs` (`talent.created` timestamp projection).
- Read-only route `docflow-next/src/app/api/constellation/route.ts` (`GET`).
- Client component `docflow-next/src/components/ContextualConstellation.tsx` (using `.ctx-constellation-*` CSS namespace) + focused tests.

## 3. Zod Contracts (`docflow-next/src/lib/constellation/schemas.ts`)

All object schemas use `.strict()` so no extra field (`company_id`, `summary`, `source_talent_id`, email/CPF/phone) can leak past `ConstellationSnapshotSchema.parse(...)`.

To keep `schemas.ts` safely importable in both server and client bundles without pulling in `mongodb`:
- Reuses `MatchConfidenceLevelSchema` and `MatchSeniorityLevelSchema` (`junior | pleno | senior | staff`) from [docflow-next/src/lib/matching/schemas.ts](../../../docflow-next/src/lib/matching/schemas.ts).
- Reuses `ProcessStageSchema` and `SlaStatusSchema` from [docflow-next/src/lib/pipeline/schemas.ts](../../../docflow-next/src/lib/pipeline/schemas.ts).
- Defines `ConstellationJobStatusSchema = z.enum(['aberta', 'pausada', 'fechada'])` matching `JobStatusSchema`.

Constants and environment helpers:
- `CONSTELLATION_VIEWBOX = { width: 960, height: 560, centerX: 480, centerY: 280, padding: 48 } as const`
- `CONSTELLATION_ALGORITHM_VERSION = 'constellation-v1' as const`
- `DENSITY_LIMITS`:
  - `compact`: `{ maxJobs: 8, maxTalents: 24, maxEdges: 96 }`
  - `balanced`: `{ maxJobs: 12, maxTalents: 48, maxEdges: 160 }`
  - `expanded`: `{ maxJobs: 20, maxTalents: 96, maxEdges: 240 }`
- `getStaleThresholdDays()`: `DOCFLOW_CONSTELLATION_STALE_DAYS`, default `14`, clamped `1..365`.
- `getNewThresholdDays()`: `DOCFLOW_CONSTELLATION_NEW_DAYS`, default `7`, clamped `1..90`.
- `getMaxConstellationJobs()`: `DOCFLOW_CONSTELLATION_MAX_JOBS`, default `20`, clamped `1..50`.

Errors:
- `ConstellationNotFoundError` (`statusCode = 404`)
- `ConstellationValidationError` (`statusCode = 422`)

## 4. Deterministic Graph Builder (`docflow-next/src/lib/constellation/graph.ts`)

`buildConstellationSnapshot(input)` is pure, synchronous, and accepts injectable `now?: Date`, `staleThresholdDays?: number`, and `newThresholdDays?: number`:

1. **Focus mode:** `'job'` if `filters.job_id` is set (prioritized if both are set while retaining both), `'talent'` if only `filters.talent_id` is set, else `'overview'`.
2. **Glow intensity:** `score === null ? 0 : round3(clamp((score - 30) / 70, 0, 1))`.
3. **New-talent detection:** `is_new = true` strictly when `created_at_hint` parses to a finite timestamp with `0 <= nowMs - createdMs <= newThresholdDays * 86_400_000`.
4. **Job staleness reasons (deduplicated):**
   - `no_ranking_snapshot`: no ranking entry, `ranking_source === 'computed_live'`, or invalid/missing `ranking_applied_at`.
   - `ranking_older_than_threshold`: `nowMs - rankingMs > staleThresholdDays * 86_400_000`.
   - `source_newer_than_ranking`: any talent linked via that job's ranking scores or process has a valid `source_updated_at > ranking_applied_at`.
   - `process_sla_breached`: any non-terminal process for the job has `sla.sla_status === 'breached'`.
   - `process_unresponsive`: any non-terminal process for the job has `sla.is_unresponsive === true`.
5. **Talent staleness reasons (deduplicated):**
   - From primary process (non-terminal): `process_sla_breached`, `process_unresponsive`.
   - From reference job (focus job in `'job'` mode, else best-scoring returned job or process job): `no_ranking_snapshot`, `ranking_older_than_threshold`, `source_newer_than_ranking` (when talent's `source_updated_at > ranking_applied_at`).
6. **Filtering & retention:**
   - Excludes `fechada` jobs when `!include_closed`, except focused `job_id`.
   - Excludes stale nodes when `!include_stale`, except focused `job_id` / `talent_id`.
   - Filters non-shortlisted talents when `shortlisted_only`, except focused `talent_id`.
   - Deterministic sorting keeps focused items first, then score/activity/status priority, then ID ascending.
   - Applies `DENSITY_LIMITS[filters.density]` while always retaining focused IDs; sets `meta.truncated = true` whenever jobs, talents, or edges are trimmed.
7. **Edge generation:**
   - `strong_match`: `score >= filters.min_score`.
   - `pipeline`: process linking returned job & talent (preserved even if `score < filters.min_score`).
   - `shortlist`: for `talent.shortlisted === true`, links to focused job (if returned) and/or highest-scoring returned job (max 2 shortlist edges per talent).
8. **Masking & boundary parse:** masks `title`, `team`, `display_name`, and `role` via `maskText`; returns `ConstellationSnapshotSchema.parse(...)`.

## 5. Deterministic Elliptical Layout (`docflow-next/src/lib/constellation/layout.ts`)

Pure SVG coordinate solver for `viewBox 960 × 560` (center `480, 280`, safe inner rectangle `[48, 912] × [48, 512]`):

- **Overview mode:**
  - Single job pinned at `(480, 280)`; multiple jobs distributed evenly on inner ellipse `(rx = 210, ry = 130)` starting at `-\pi/2`.
  - Connected talents grouped by strongest anchor job and placed around their anchor using golden-angle offset (`\phi = 2.399963229728653` rad) with deterministic radius buckets.
  - Unconnected talents placed on outer halo `(rx = 410, ry = 225)`.
- **Job-focused mode:**
  - Focused job pinned at `(480, 280)` (`r = 22`).
  - Connected talents assigned to concentric elliptical orbits:
    - Inner `(rx = 165, ry = 115)`: `focus_score >= 85` or active `pipeline` edge.
    - Middle `(rx = 290, ry = 185)`: `focus_score >= 70` or `shortlisted`.
    - Outer `(rx = 400, ry = 232)`: remaining connected talents.
  - Unrelated jobs and talents dimmed on the far perimeter.
- **Talent-focused mode:**
  - Focused talent pinned at `(480, 280)`.
  - Connected jobs placed radially inversely proportional to score:
    $$t = 1 - \mathrm{clamp}(\text{score}/100, 0, 1), \quad r_x = 155 + 220t, \quad r_y = 105 + 125t$$
  - Other talents dimmed on the outer perimeter.
- **Collision avoidance:** 3 deterministic repulsion passes keeping `dist >= r_a + r_b + 8`, leaving center-pinned nodes stationary, clamping to `[48, 912] × [48, 512]`, guarding zero-distance pairs with a deterministic fallback angle, and ensuring zero `NaN`/`Infinity`.

## 6. API Contract (Batch 2)

`GET /api/constellation`
- **Auth:** `requireRequestContext` (`401` when unauthenticated).
- **Query params:** strict `ConstellationFilterSchema` (`422` on invalid input).
- **Tenant check:** if `job_id` or `talent_id` is supplied and missing or outside `ctx.company_id`, returns uniform `404`.
- **Response (`200`):** `ConstellationSnapshot` JSON (read-only, zero mutations, zero LLM calls).
- **Headers:** `Cache-Control: no-store`.

## 7. UI Component Plan (`ContextualConstellation.tsx`, Batch 3)

- Namespaced with `.ctx-constellation-*` CSS classes (`D5`).
- Filter toolbar: density (`compact` / `balanced` / `expanded`), `min_score` slider (`50..90`), `shortlisted_only`, `include_closed`, `include_stale`, focus reset button, and `meta.truncated` notice.
- Concise disclaimer banner: *"Shortlist é global por talento no cadastro atual (não específico por vaga)."* (`D5`).
- Interactive inline `<svg viewBox="0 0 960 560">` with:
  - Distinct visual grammar: job hexagons/larger nodes, talent circles, `strong_match` solid glow-weighted lines, `pipeline` stage-accented lines, `shortlist` dashed lines, stale dashed/muted rings.
  - Subtle pulse CSS keyframe strictly on `is_new` talent rings, wrapped in `@media (prefers-reduced-motion: no-preference)`.
  - Click/keyboard selection (`Enter`/`Space`) triggering deterministic mode reorganization (`overview` ↔ `job` ↔ `talent`).
  - Side detail summary panel showing selected node attributes, stale reasons, and navigation shortcut into Match/Pipeline drawers.
- Responsive mobile fallback (`<= 760px`): accessible structured list/table view with **zero continuous animations**.
- Full loading, empty, error, cancellation (`AbortController`), and retry states.

## 8. Trade-Offs & Rollback

- **SVG + pure layout math vs graph libraries:** zero bundle bloat, zero npm supply-chain risk, SSR-safe, and deterministic snapshots; density caps (`20/96/240`) keep SVG DOM well within budget.
- **Honest freshness hints vs schema backfill:** avoids inventing fake `created_at`/`updated_at` timestamps or running destructive migrations; cleanly displays `no_ranking_snapshot` / absent pulse when source metadata is missing.
- **Rollback:** purely additive and read-only — removing the `src/lib/constellation/`, `GET /api/constellation`, and `ContextualConstellation.tsx` surface cleanly rolls back Fase 9 with zero DB or data impact.
