# Tasks — `phase3-explainable-ats-match`

All implementation tasks (`S1`–`S7`) are gated on `S0` human approvals for decisions `D1`–`D5` and LGPD policy items `L1`–`L4`.

## Ordered Implementation Checklist

- [x] **S0 — Human Approvals (`D1`–`D5` & `L1`–`L4`) — Approved 2026-12-23**
  - [x] Approve `D1`: legacy parity (`matchAtsForJob` + default 8-key `GET /api/jobs/[jobId]/matches` untouched) + separate `match_rankings` / `match_ranking_items` leaving `match_results` for chat LTM.
  - [x] Approve `D2`: exact deterministic 5-factor formula and explicit `talent.summary` policy (Option A: exclude raw `talent.summary` from both evidence dumps AND scoring, and exclude `talent.match_ats` opaque baseline).
  - [x] Approve `D3`: deterministic confidence rubric and thresholds (`high >= 0.80`, `medium 0.50..0.79`, `low < 0.50`).
  - [x] Approve `D4`: batch apply scope (`1..50` deduped jobs, `aberta`/`pausada` only, mandatory `preview-batch` + `preview_hash` + `confirmed: true`, replay guard, all-or-nothing `withTransaction`).
  - [x] Approve `D5`: preset RBAC (`recruiter` custom presets + apply vs `admin`-only `is_default`), empty initial DB with read-only `recommended_templates` catalog, and updating [authIsolation.test.ts](../../../docflow-next/src/__tests__/authIsolation.test.ts) & [concurrency.test.ts](../../../docflow-next/src/__tests__/concurrency.test.ts) fixtures for `CF-1`/`CF-5`.
  - [x] Approve `L1`–`L4`: LGPD Art. 7º/20 legal basis & decision-support notice, right-to-explanation format, `location_availability` coarse `work_mode` + city/UF (never CEP/street/neighborhood) + `availability` bucket + `summary` exclusion, and immutable snapshots without TTL (erasure tracked in Fase 11).

- [x] **S1 — Pure Matching Core & Fail-Closed Production Audit (`CF-6`)**
  - [x] Create `docflow-next/src/lib/matching/schemas.ts`: strict Zod contracts (`MatchFactorKeySchema`, `MatchConfigSourceSchema`, `MatchConfidenceSchema`, `MatchFactorBreakdownSchema`, `MatchGapsSchema`, `MatchRankingItemSchema`, `MatchRankingHeaderSchema`, extended `SaveMatchConfigInputSchema`, `MatchPreviewInputSchema`, `MatchPreviewDiffSchema`, `MatchPresetCreateSchema`, `MatchPresetUpdateSchema`, `MatchBatchPreviewInputSchema`, `MatchPresetApplyBatchInputSchema`, error classes, `MAX_SYNC_RANKING_TALENTS`).
  - [x] Create `docflow-next/src/lib/matching/guardrails.ts`: reuse `PII_HEADER_TOKENS`, `PROTECTED_ATTRIBUTE_HEADER_TOKENS`, `normalizeHeaderKey`, `scanCellForPii` from [docflow-next/src/lib/imports/piiGuard.ts](../../../docflow-next/src/lib/imports/piiGuard.ts) plus matching proxy blocklist; HTML/control-char strip + `maskText` sanitizer; neutral PT-BR `suggestion_pt`.
  - [x] Create `docflow-next/src/lib/matching/engine.ts`: pure deterministic 5-factor scoring (`MATCH_ALGORITHM_VERSION = 'ats-explain-v1'`, zero LLM, zero `talent.match_ats` fallback), largest-remainder contribution reconciliation (`sum(contribution) === score`), deterministic tie-break (`score DESC, confidence.score DESC, talent_id ASC`), structured non-PII evidence (zero raw `talent.summary` dumps), `missing_skills`, `gaps`, and `confidence`.
  - [x] Create `docflow-next/src/lib/matching/previewHash.ts`: canonical deterministic SHA-256 hash helpers for single-job and batch previews.
  - [x] Update [docflow-next/src/lib/security/audit.ts](../../../docflow-next/src/lib/security/audit.ts): fix `CF-6` so `DOCFLOW_AUDIT_STRICT=0` is forbidden/ignored when `NODE_ENV === 'production'`.
  - [x] Add initial pure unit tests verifying scoring invariants, reconciliation, tie-breaking, guardrails, and `preview_hash` determinism.

- [x] **S2 — Migration `003`, Indexes, Stub Parity & Immutable Rankings**
  - [x] Update [docflow-next/src/lib/db/migrations.ts](../../../docflow-next/src/lib/db/migrations.ts): keep `PHASE1_MIGRATIONS` and `PHASE2_MIGRATIONS` untouched; add `PHASE3_MIGRATIONS` (`003_phase3_explainable_matches` creating indexes for `match_rankings`, `match_ranking_items`, `match_presets`, and `match_batch_applies`) and append to `ALL_MIGRATIONS`. Leave `match_results` untouched.
  - [x] Update [docflow-next/src/lib/db/mongo.ts](../../../docflow-next/src/lib/db/mongo.ts): mirror Phase 3 indexes in `ensureCoreIndexes(db)`.
  - [x] Update [docflow-next/src/lib/ecosystemStore.ts](../../../docflow-next/src/lib/ecosystemStore.ts): add memory-stub parity collections (`matchRankings`, `matchRankingItems`, `matchPresets`, `matchBatchApplies`).
  - [x] Create `docflow-next/src/lib/matching/rankings.ts`: bounded pool enforcement (`MAX_SYNC_RANKING_TALENTS`, `CF-3`), immutable snapshot writer (`recalculateJobMatches` recording `previous_ranking_id`, `previous_rank`, `rank_delta`, `previous_score`, `score_delta`, `weights_snapshot`, `algorithm_version`), side-effect-free `previewJobMatchChanges`, paginated `listRankingHistory`, `getLatestRankingWithItems`, and `getCandidateExplanation`.
  - [x] Update [docflow-next/src/__tests__/migrationsAndTransactions.test.ts](../../../docflow-next/src/__tests__/migrationsAndTransactions.test.ts) to expect `ALL_MIGRATIONS` versions `['001', '002', '003']` and verify Phase 3 indexes.

- [x] **S3 — Harden `matchConfigs.ts` & Implement `presets.ts`**
  - [x] Update [docflow-next/src/lib/matchConfigs.ts](../../../docflow-next/src/lib/matchConfigs.ts):
    - Enforce `getJob(jobId, ctx)` ownership on read/history/save returning uniform `404` (`CF-1`).
    - Materialize baseline `v1` (`source: 'baseline'`, `active: false`) inside first save transaction (`CF-5`).
    - Run `guardrails.ts` check on unknown keys and sanitized `note` (`CF-4`).
    - Add provenance fields (`source`, `preset_id`, `preset_version`, `note`).
    - Support optional `recalculate: true` + `preview_hash` verification inside `withTransaction`.
    - Paginate `listMatchConfigHistory` (`limit`, `before_version`).
  - [x] Create `docflow-next/src/lib/matching/presets.ts`: company-scoped CRUD (`listPresets`, `getPreset`, `createPreset`, `updatePreset` with `expected_version`, `archivePreset` soft-delete), unique `(company_id, slug)`, RBAC per `D5`, `previewBatch` (side-effect-free `1..50` deduped non-closed jobs + canonical `preview_hash`), and transactional `applyBatch` (`{ confirmed: true, preview_hash, job_ids }`, replay guard via `match_batch_applies`, all-or-nothing `withTransaction`, fail-closed `audit_logs`).

- [x] **S4 — API Route Handlers**
  - [x] Update [docflow-next/src/app/api/jobs/[jobId]/match-config/route.ts](../../../docflow-next/src/app/api/jobs/[jobId]/match-config/route.ts): wire `JobNotFoundError` → `404`, `MatchGuardrailError` → `422` (`suggestion_pt`), `sum`/`delta` in `422`, and provenance fields.
  - [x] Update [docflow-next/src/app/api/jobs/[jobId]/matches/route.ts](../../../docflow-next/src/app/api/jobs/[jobId]/matches/route.ts): preserve exact untouched 8-key payload when `explain !== '1'`; return explainable ranking snapshot/breakdown when `?explain=1`.
  - [x] Create `docflow-next/src/app/api/jobs/[jobId]/match-config/preview/route.ts` (`POST`).
  - [x] Create `docflow-next/src/app/api/jobs/[jobId]/match-config/history/route.ts` (`GET`).
  - [x] Create `docflow-next/src/app/api/jobs/[jobId]/matches/recalculate/route.ts` (`POST`).
  - [x] Create `docflow-next/src/app/api/jobs/[jobId]/matches/history/route.ts` (`GET`).
  - [x] Create `docflow-next/src/app/api/jobs/[jobId]/matches/explain/[talentId]/route.ts` (`GET`).
  - [x] Create `docflow-next/src/app/api/match-presets/route.ts` (`GET`, `POST`).
  - [x] Create `docflow-next/src/app/api/match-presets/[presetId]/route.ts` (`GET`, `PATCH`, `DELETE`).
  - [x] Create `docflow-next/src/app/api/match-presets/[presetId]/preview-batch/route.ts` (`POST`).
  - [x] Create `docflow-next/src/app/api/match-presets/[presetId]/apply-batch/route.ts` (`POST`).
  - [x] Confirm zero `PUT`/`PATCH`/`DELETE` handlers exist for `match_rankings` or `match_ranking_items` and zero autonomous mutation tools are added to [docflow-next/src/lib/agent/tools/matchTools.ts](../../../docflow-next/src/lib/agent/tools/matchTools.ts).

- [x] **S5 — Accessible UI (`MatchConfigModal.tsx`, `MatchExplainDrawer.tsx` & `page.tsx`)**
  - [x] Create `docflow-next/src/components/MatchConfigModal.tsx`: weights tab (blue/green/gray hierarchy — never red for weights; exact sum/delta; `expected_version`; optional `note` & `recalculate`), presets tab (CRUD/archive), preview tab (side-effect-free deltas), history tab (provenance), batch apply tab (`preview-batch` → explicit unchecked confirmation checkbox → `apply-batch`), ARIA/keyboard/focus-trap/`AbortController`/`prefers-reduced-motion`.
  - [x] Create `docflow-next/src/components/MatchExplainDrawer.tsx`: score, rank/score deltas, confidence pill & signals, 5 factor contribution bars summing to score, verifiable non-PII evidence, `missing_skills`, `gaps`, weights snapshot, `algorithm_version`, LGPD decision-support notice (`L1`), ARIA/keyboard/`prefers-reduced-motion`.
  - [x] Update [docflow-next/src/app/page.tsx](../../../docflow-next/src/app/page.tsx) minimally: replace inline `matchConfigOpen` modal with `MatchConfigModal`, wire `Matches` tab to `?explain=1` + `Recalcular matches` + snapshot version selector + `MatchExplainDrawer`, and keep `Vagas` action button wired.

- [x] **S6 — Focused Vitest Suites & Playwright E2E**
  - [x] Create `docflow-next/src/__tests__/matchFairnessAndGuardrails.test.ts` (protected attributes, proxies, prototype keys, `suggestion_pt`, zero `talent.match_ats` fallback, deterministic tie-breaks, legacy parity untouched).
  - [x] Create `docflow-next/src/__tests__/matchConfigsAndBatchBounds.test.ts` (sum `!== 100` delta, `expected_version` `409`, baseline `v1` materialization, `MAX_SYNC_RANKING_TALENTS` `422`, `1..50` batch bounds, `fechada` rejection, pagination bounds).
  - [x] Create `docflow-next/src/__tests__/matchSnapshotImmutability.test.ts` (immutable `match_rankings`/`match_ranking_items`, `previous_ranking_id`/`rank_delta`/`score_delta`, `match_results` untouched, exact contribution sum reconciliation, no destructive routes).
  - [x] Create `docflow-next/src/__tests__/matchPresetBatchSecurity.test.ts` (preset unique slug, soft-archive retaining historical config weights, `.strict()` `{ confirmed: true, preview_hash, job_ids }`, stale/replayed `preview_hash` `409`, all-or-nothing rollback on error, `DOCFLOW_AUDIT_STRICT=0` blocked in production `CF-6`).
  - [x] Create `docflow-next/src/__tests__/matchEvidenceSafety.test.ts` (zero raw `talent.summary` dumps, HTML/control-char strip, `scanCellForPii` + `maskText` redaction on evidence/notes/presets, `missing_skills`/`gaps`/`confidence` determinism).
  - [x] Create `docflow-next/src/__tests__/matchTenantIsolation.test.ts` (`401` unauth, `403` `viewer` mutations, uniform `404` across companies for jobs/configs/rankings/explain/presets/batch apply).
  - [x] Update [docflow-next/src/__tests__/authIsolation.test.ts](../../../docflow-next/src/__tests__/authIsolation.test.ts) (`JOB_SHARED` fixture per `CF-1`/`D5`) and [docflow-next/src/__tests__/concurrency.test.ts](../../../docflow-next/src/__tests__/concurrency.test.ts) (`JOB_CONC_1` fixture + expect baseline `v1` + `v2` per `CF-1`/`CF-5`/`D5`).
  - [x] Create `docflow-next/e2e/match.spec.ts` (edit weights, preview deltas, save new version, verify history provenance, open `MatchExplainDrawer`, verify factor bars sum to score, blocked proxy term feedback, preset create + batch preview + explicit confirmation checkbox apply).

- [x] **S7 — Independent Review, Compose `rs0` Smoke Test & Closure**
  - [x] Independent `DocFlow Reviewer` review & validation (2026-12-23): verdict **`APPROVE`** (`npm run typecheck` exit 0, `npm test` **24/24 files, 239/239 tests passed** in `2.32s`, `npm run build` exit 0 Next.js `16.5.1` Turbopack `15/15` static pages, Playwright `npm run test:e2e` **6/6 passed** in `13.7s` on isolated `:5174` prior to the 1-line test-type + `getPreset` admin guard fixes).
  - [ ] Independent `DocFlow Trust & Safety` sign-off verifying blockers `B1`–`B7` and codebase gaps `CF-1`–`CF-9`. *(Deferred/not executed in this cut; recommended before external production rollout)*
  - [ ] Human maintainer runs Compose `rs0` smoke test verifying migration `003_phase3_explainable_matches`, immutable snapshots across restart, replay guard, and cross-tenant isolation. *(Deferred/not executed in this cut; recommended before external production rollout)*
  - [x] Human approval (2026-12-23) to close Fase 3 with `DocFlow Reviewer` verdict **`APPROVE`**, update [ROADMAP_ECOSSISTEMA_INTELIGENTE.md](../../../ROADMAP_ECOSSISTEMA_INTELIGENTE.md), and archive `openspec/changes/phase3-explainable-ats-match/` to `openspec/changes/archive/phase3-explainable-ats-match/`.

### Residual Low Items (2026-12-23)

- `saveMatchConfig` allows storing `source: 'preset'` with `preset_version: null` if a referenced `preset_id` does not resolve (optional policy confirmation).
- `computeSingleMatchPreviewHash` is tenant-scoped rather than bound to `recruiter_id` (confirm vs `AC-18`).
- No dedicated unit test covers `getPreset(..., { includeArchived: true })` with non-admin role.

## Human-Run Validation Commands

From `docflow-next/`:

```bash
npm run typecheck
npm test
npm run build
npm run test:e2e
```

From repository root (Compose MongoDB `rs0` smoke test):

```bash
# Supply non-empty DOCFLOW_AUTH_SECRET and DOCFLOW_CREDENTIALS_KEY via .env
docker compose up -d --build
docker compose ps   # verify mongo rs0 is healthy
# Verify migration 003_phase3_explainable_matches applied once in schema_migrations
# Save weights for a job -> verify baseline v1 + v2 in match_configs
# Recalculate matches -> verify match_rankings + match_ranking_items populated and match_results untouched
# Run preset preview-batch -> apply-batch -> verify replay with same preview_hash returns 409
# Verify cross-tenant company_b receives uniform 404 on job/preset/ranking routes
docker compose restart web mongo
# Verify match_configs, match_rankings, match_ranking_items, match_presets, and audit_logs persist
```
