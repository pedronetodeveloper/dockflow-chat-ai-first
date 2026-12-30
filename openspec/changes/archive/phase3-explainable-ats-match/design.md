# Design — `phase3-explainable-ats-match`

## 1. Context & Verified Existing Building Blocks

Fase 3 builds directly on the TypeScript/MongoDB foundation from Fase 1 and Fase 2 (`phase2-csv-excel-import`, CSV-only cut) inside `docflow-next`, without duplicating domain stores or adding new npm dependencies.

| Existing Module | Reused Capabilities & Verified Facts |
| --- | --- |
| [docflow-next/src/lib/matchConfigs.ts](../../../docflow-next/src/lib/matchConfigs.ts) | `MatchWeightsSchema`, `SaveMatchConfigInputSchema`, `MatchConfigPublicSchema`, `DEFAULT_MATCH_WEIGHTS` (`40/25/15/10/10`), `MatchConfigValidationError`, `MatchConfigConflictError`, `getActiveMatchConfig`, `listMatchConfigHistory`, `saveMatchConfig`. Currently lacks `getJob` ownership check (`CF-1`), baseline `v1` materialization (`CF-5`), guardrail check (`CF-4`), and provenance fields. |
| [docflow-next/src/lib/matches.ts](../../../docflow-next/src/lib/matches.ts) | `JobMatchSchema` (exact 8 keys), `JobMatchListSchema`, `ListMatchesOptionsSchema`, `matchAtsForJob` / `matchAts` (legacy `JOB_101`: `99, 84, 32, 56`), `listMatches`. Kept intact for legacy parity (`D1` Option A). |
| [docflow-next/src/lib/jobs.ts](../../../docflow-next/src/lib/jobs.ts) | `getJob(jobId, ctx)`, `JobSchema`, `JobSenioritySchema`, `JobStatusSchema` (`aberta`, `pausada`, `fechada`), `JobNotFoundError`. |
| [docflow-next/src/lib/talents.ts](../../../docflow-next/src/lib/talents.ts) | `searchTalents({}, ctx)`, `TalentSchema`, `TalentSenioritySchema` (`junior`, `pleno`, `senior`, `staff`). |
| [docflow-next/src/lib/session/ltm.ts](../../../docflow-next/src/lib/session/ltm.ts) | Writes chat LTM shortlists into `match_results` (line 272). **Must remain untouched by Fase 3 (`CF-7`).** |
| [docflow-next/src/lib/db/mongo.ts](../../../docflow-next/src/lib/db/mongo.ts) | `getMongoDb`, `isMemoryStubMode`, `ensureCoreIndexes`. |
| [docflow-next/src/lib/db/migrations.ts](../../../docflow-next/src/lib/db/migrations.ts) | `PHASE1_MIGRATIONS`, `PHASE2_MIGRATIONS`, `ALL_MIGRATIONS`, `runPendingMigrations`. Keep `PHASE1_MIGRATIONS` and `PHASE2_MIGRATIONS` untouched; append `PHASE3_MIGRATIONS`. |
| [docflow-next/src/lib/db/transactions.ts](../../../docflow-next/src/lib/db/transactions.ts) | `withTransaction` (`DOCFLOW_MONGO_TRANSACTIONS=required`). |
| [docflow-next/src/lib/security/audit.ts](../../../docflow-next/src/lib/security/audit.ts) | `recordAuditEvent` (append-only `audit_logs`, optional `session`, `critical: true`). `isStrictAuditEnabled()` currently permits `DOCFLOW_AUDIT_STRICT=0` in production (`CF-6`). |
| [docflow-next/src/lib/security/redact.ts](../../../docflow-next/src/lib/security/redact.ts) | `redactString`, `redactValue`, `safeLog`. |
| [docflow-next/src/lib/imports/piiGuard.ts](../../../docflow-next/src/lib/imports/piiGuard.ts) | `PII_HEADER_TOKENS`, `PROTECTED_ATTRIBUTE_HEADER_TOKENS`, `normalizeHeaderKey`, `scanCellForPii`. Reused safely in matching guardrails and evidence sanitization. |
| [docflow-next/src/lib/imports/previewHash.ts](../../../docflow-next/src/lib/imports/previewHash.ts) | Canonical SHA-256 pattern reused by `src/lib/matching/previewHash.ts`. |
| [docflow-next/src/lib/moderation/index.ts](../../../docflow-next/src/lib/moderation/index.ts) | `maskText` for redacting PII in evidence strings, notes, and preset metadata. |
| [docflow-next/src/lib/ecosystemStore.ts](../../../docflow-next/src/lib/ecosystemStore.ts) | Memory-stub parity collections (`matchConfigHistory`, etc.) extended with Phase 3 collections. |
| [docflow-next/src/lib/agent/tools/matchTools.ts](../../../docflow-next/src/lib/agent/tools/matchTools.ts) | Read-only `job_matches` AI SDK tool; stays read-only (`AC-21`). |
| [docflow-next/src/app/page.tsx](../../../docflow-next/src/app/page.tsx) | Existing inline `matchConfigOpen` modal (lines 1131–1161) and `Matches` / `Vagas` tabs. |

## 2. Deterministic 5-Factor Scoring Engine (`src/lib/matching/engine.ts`)

**Algorithm version:** `MATCH_ALGORITHM_VERSION = 'ats-explain-v1'`.
Zero LLM calls, zero network I/O, zero fallback to `talent.match_ats` (`CF-2`).

### Text & Token Normalization

- Lowercase, NFD accent-strip, replace non-alphanumeric (preserving `+`, `#`, `.` inside tech tokens like `c++`, `c#`, `node.js`) with spaces, collapse whitespace, deduplicate into `Set<string>`.
- Strip HTML/script tags and ASCII control characters before display or evidence construction.

### Factor Raw Scores (`0..100`)

| Factor Key | Inputs (Allowlisted Non-PII) | Deterministic Raw Score Formula |
| --- | --- | --- |
| `technical_skills` | `job.skills`, `talent.skills` | If `job.skills.length === 0`: raw score `50` (neutral) and flag `missing_job_skills`. Else: `matched = count(jobSkill in talentSkills)`, `raw = round((matched / job.skills.length) * 100)`. Record `matched_skills[]` and `missing_skills[]`. |
| `related_experience` | **Pending `D2`/`L3` confirmation:** Option A (recommended): `job.title` + `job.team` vs `talent.role` + `talent.domains` (structured fields only; **zero `talent.summary` use**). Option B: same plus sanitized `talent.summary` token overlap (never dumped raw in evidence). | Extract non-stopword domain/role tokens from job and talent. If job or talent has zero tokens: raw `50` (neutral) and record corresponding `data_gaps`. Else: overlap ratio `min(1, intersection / max(1, min(jobTokens.size, 6))) * 100`. |
| `seniority` | `job.seniority`, `talent.seniority` (`junior=1`, `pleno=2`, `senior=3`, `staff=4`) | `diff = talentRank - jobRank`. If `diff === 0`: `100` (`aligned`). If `diff === 1`: `90` (`above`). If `diff >= 2`: `75` (`above`). If `diff === -1`: `65` (`below`). If `diff === -2`: `35` (`below`). If `diff <= -3`: `15` (`below`). |
| `location_availability` | `job.location`, `talent.location`, `talent.availability` (governed by `L3`) | Detect `work_mode` (`remoto`, `hibrido`, `presencial`, `unknown`) and optional city/UF token (never CEP/street/bairro). `remoto` job matches `remoto` (`100`) or `hibrido` (`85`) or `presencial` (`50`). `hibrido`/`presencial` job matches same city/UF or `remoto` if flexible (`70`–`100`), else `35` (`location_mismatch: true`). Adjust up to `-15` only when explicit unavailability is indicated (or neutral `0` when `availability` missing, adding `missing_availability` data gap). |
| `job_context` | `job.team`, `job.title`, `talent.domains`, `talent.role` | Measures alignment between job functional context (`team`, `title` domain keywords) and candidate domain/role tags (`talent.domains`, `talent.role`). If no context tokens exist on either side: raw `50` (neutral) and flag `missing_job_context` / `missing_domains`. Else: `round(min(1, overlap / max(1, contextTokens.size)) * 100)`. |

> **Reconciliation note (`D2`/`L3`):** Raw `talent.summary` is **always excluded** from structured evidence payloads (`AC-11`). Whether `related_experience` excludes `talent.summary` from **scoring as well** (Option A, Trust & Safety recommendation) or allows sanitized token overlap (Option B) is explicitly gated on human sign-off of `D2` and `L3`.

### Largest-Remainder Contribution Reconciliation

Given integer weights $w_i \in [0, 100]$ with $\sum_{i=1}^{5} w_i = 100$ and raw scores $r_i \in [0, 100]$:

1. Compute exact weighted contributions $e_i = \frac{r_i \cdot w_i}{100}$ and total $T = \text{round}\left(\sum_{i=1}^{5} e_i\right)$, clamped to $[0, 100]$.
2. Set base integer contributions $c_i = \lfloor e_i \rfloor$ and remainders $\rho_i = e_i - c_i$.
3. Let deficit $d = T - \sum_{i=1}^{5} c_i$. Distribute `+1` to the top $d$ factors ordered by $\rho_i \text{ DESC}$, then $w_i \text{ DESC}$, then canonical key order. (Never assign `+1` to a factor with $w_i = 0$.)
4. Post-condition invariant: $\sum_{i=1}^{5} c_i === T$ and every $c_i \in [0, w_i]$.

### Deterministic Tie-Breaking

Sort descending by:
1. `score DESC`
2. `confidence.score DESC`
3. `talent_id ASC` (lexicographic)

### Deterministic Confidence Rubric (`D3`)

Observed non-empty signals (sum of weights = `1.00`):
- `job_skills` (`0.25`)
- `talent_skills` (`0.25`)
- `talent_role_and_domains` (`0.20`)
- `seniority_pair` (`0.10`)
- `location_pair` (`0.10`)
- `talent_availability` (`0.05`)
- `job_context_tokens` (`0.05`)

Compute `confidence.score = round(sum(present weights), 2)`.
- `level = 'high'` when `score >= 0.80`
- `level = 'medium'` when `score >= 0.50 && score < 0.80`
- `level = 'low'` when `score < 0.50`

## 3. Core Zod Contracts (`docflow-next/src/lib/matching/schemas.ts`)

```ts
export const MatchFactorKeySchema = z.enum([
  'technical_skills',
  'related_experience',
  'seniority',
  'location_availability',
  'job_context',
]);

export const MatchConfigSourceSchema = z.enum([
  'baseline',
  'manual',
  'preset',
  'batch_preset',
]);

export const MatchConfidenceLevelSchema = z.enum(['high', 'medium', 'low']);

export const MatchConfidenceSchema = z.object({
  level: MatchConfidenceLevelSchema,
  score: z.number().min(0).max(1),
  present_signals: z.array(z.string()),
  missing_signals: z.array(z.string()),
});

export const MatchFactorBreakdownSchema = z.object({
  key: MatchFactorKeySchema,
  label_pt: z.string(),
  weight: z.number().int().min(0).max(100),
  raw_score: z.number().int().min(0).max(100),
  contribution: z.number().int().min(0).max(100),
  evidence: z.array(z.string().max(240)).max(12),
});

export const MatchGapsSchema = z.object({
  seniority_gap: z.object({
    direction: z.enum(['below', 'aligned', 'above']),
    delta: z.number().int().min(-3).max(3),
    job_seniority: JobSenioritySchema,
    talent_seniority: TalentSenioritySchema,
  }),
  location_mismatch: z.boolean(),
  location_detail: z.string().max(160),
  data_gaps: z.array(z.string().max(80)),
});

export const MatchRankingItemSchema = z.object({
  ranking_id: z.string().min(1),
  job_id: z.string().min(1),
  talent_id: z.string().min(1),
  display_name: z.string(),
  role: z.string(),
  seniority: TalentSenioritySchema,
  location: z.string(),
  shortlisted: z.boolean(),
  rank: z.number().int().min(1),
  previous_rank: z.number().int().min(1).nullable(),
  rank_delta: z.number().int().nullable(), // previous_rank - rank (positive = moved up)
  score: z.number().int().min(0).max(100),
  previous_score: z.number().int().min(0).max(100).nullable(),
  score_delta: z.number().int().nullable(), // score - previous_score
  factors: z.array(MatchFactorBreakdownSchema).length(5),
  missing_skills: z.array(z.string().max(80)),
  gaps: MatchGapsSchema,
  confidence: MatchConfidenceSchema,
});

export const MatchRankingHeaderSchema = z.object({
  ranking_id: z.string().min(1),
  job_id: z.string().min(1),
  version: z.number().int().min(1),
  config_id: z.string().min(1),
  config_version: z.number().int().min(1),
  weights_snapshot: MatchWeightsSchema,
  algorithm_version: z.string().min(1),
  trigger: z.enum(['manual_recalculate', 'config_save', 'preset_apply', 'batch_preset']),
  previous_ranking_id: z.string().min(1).nullable(),
  talent_count: z.number().int().min(0),
  created_by: z.string().min(1),
  created_at: z.string().min(1),
});

export const SaveMatchConfigInputSchema = MatchWeightsSchema.extend({
  expected_version: z.number().int().min(1).optional(),
  note: z.string().trim().max(280).optional(),
  preset_id: z.string().min(1).max(64).optional(),
  preset_version: z.number().int().min(1).optional(),
  recalculate: z.boolean().optional(),
  preview_hash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();

export const MatchPreviewInputSchema = MatchWeightsSchema.extend({
  top_n: z.number().int().min(1).max(100).default(20),
}).strict();

export const MatchPreviewDiffSchema = z.object({
  job_id: z.string().min(1),
  base_config_version: z.number().int().min(1),
  base_ranking_id: z.string().nullable(),
  talent_count: z.number().int().min(0),
  unchanged_count: z.number().int().min(0),
  average_score_delta: z.number(),
  top_movers: z.array(
    z.object({
      talent_id: z.string(),
      display_name: z.string(),
      previous_rank: z.number().int().min(1).nullable(),
      new_rank: z.number().int().min(1),
      rank_delta: z.number().int().nullable(),
      previous_score: z.number().int().min(0).max(100).nullable(),
      new_score: z.number().int().min(0).max(100),
      score_delta: z.number().int().nullable(),
    }),
  ),
  preview_hash: z.string().regex(/^[a-f0-9]{64}$/),
});

export const MatchPresetCreateSchema = z.object({
  name: z.string().trim().min(2).max(80),
  slug: z.string().trim().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).min(2).max(64).optional(),
  description: z.string().trim().max(280).default(''),
  weights: MatchWeightsSchema,
  is_default: z.boolean().optional(),
}).strict();

export const MatchPresetUpdateSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(280).optional(),
  weights: MatchWeightsSchema.optional(),
  is_default: z.boolean().optional(),
  expected_version: z.number().int().min(1).optional(),
}).strict();

export const MatchBatchPreviewInputSchema = z.object({
  job_ids: z.array(z.string().trim().min(1).max(64)).min(1).max(50),
  top_n: z.number().int().min(1).max(50).default(10),
}).strict();

export const MatchPresetApplyBatchInputSchema = z.object({
  confirmed: z.literal(true),
  preview_hash: z.string().regex(/^[a-f0-9]{64}$/),
  job_ids: z.array(z.string().trim().min(1).max(64)).min(1).max(50),
}).strict();
```

## 4. Protected-Attribute & Proxy Guardrails (`src/lib/matching/guardrails.ts`)

- Reuse `PII_HEADER_TOKENS`, `PROTECTED_ATTRIBUTE_HEADER_TOKENS`, `normalizeHeaderKey`, and `scanCellForPii` from [docflow-next/src/lib/imports/piiGuard.ts](../../../docflow-next/src/lib/imports/piiGuard.ts).
- Add matching proxy blocklist: `universidade`, `faculdade`, `escola`, `colegio`, `ano_formatura`, `formatura`, `foto`, `avatar`, `imagem`, `pronome`, `salario_anterior`, `salario_atual`, `pretensao`, `filhos`, `dependentes`, `cep`, `bairro`, `endereco`, `logradouro`, `estado_civil`, `gestante`, `gravidez`, `sindicalizado`, `sindicato`, `clube`, `naturalidade`, `signo`, `tipo_sanguineo`, `score_credito`.
- Validate unknown keys on weight payloads (fail closed `422`), text notes (`note`), preset `name`, and preset `description`.
- On violation: throw `MatchGuardrailError` (`statusCode = 422`, `code = 'protected_attribute_blocked'`, `category`, neutral PT-BR `suggestion_pt`, zero echoed PII values) and record a denied audit event.

## 5. MongoDB Collections, Indexes & Migration `003`

Append `PHASE3_MIGRATIONS` (`003_phase3_explainable_matches`) to `ALL_MIGRATIONS` in [docflow-next/src/lib/db/migrations.ts](../../../docflow-next/src/lib/db/migrations.ts), preserving `PHASE1_MIGRATIONS` and `PHASE2_MIGRATIONS` untouched. Mirror indexes in `ensureCoreIndexes(db)` inside [docflow-next/src/lib/db/mongo.ts](../../../docflow-next/src/lib/db/mongo.ts). Note: [migrationsAndTransactions.test.ts](../../../docflow-next/src/__tests__/migrationsAndTransactions.test.ts) must be updated to expect `['001', '002', '003']`.

**`match_results` is untouched** (reserved for chat LTM shortlists in [docflow-next/src/lib/session/ltm.ts](../../../docflow-next/src/lib/session/ltm.ts)).

| Collection | Key Fields | Indexes |
| --- | --- | --- |
| `match_configs` (existing, extended) | Add optional `source` (`'baseline' \| 'manual' \| 'preset' \| 'batch_preset'`), `preset_id`, `preset_version`, `note` (sanitized max 280) | Existing: `{ company_id: 1, job_id: 1, version: -1 }` (unique); `{ company_id: 1, job_id: 1, active: 1 }` |
| `match_rankings` (new, immutable) | `company_id`, `ranking_id`, `job_id`, `version`, `config_id`, `config_version`, `weights_snapshot`, `algorithm_version`, `trigger`, `previous_ranking_id`, `talent_count`, `created_by`, `created_at` | `{ company_id: 1, ranking_id: 1 }` (unique); `{ company_id: 1, job_id: 1, version: -1 }` (unique); `{ company_id: 1, job_id: 1, created_at: -1 }` |
| `match_ranking_items` (new, immutable) | `company_id`, `ranking_id`, `job_id`, `talent_id`, `rank`, `previous_rank`, `rank_delta`, `score`, `previous_score`, `score_delta`, `factors[]`, `missing_skills[]`, `gaps`, `confidence`, `created_at` | `{ company_id: 1, ranking_id: 1, rank: 1 }` (unique); `{ company_id: 1, ranking_id: 1, talent_id: 1 }` (unique); `{ company_id: 1, job_id: 1, talent_id: 1, created_at: -1 }` |
| `match_presets` (new, versioned soft-archive) | `company_id`, `preset_id`, `slug`, `name`, `description`, `weights`, `version`, `is_default`, `archived_at`, `archived_by`, `created_by`, `created_at`, `updated_at` | `{ company_id: 1, preset_id: 1 }` (unique); `{ company_id: 1, slug: 1 }` (unique); `{ company_id: 1, archived_at: 1, name: 1 }` |
| `match_batch_applies` (new, replay guard) | `company_id`, `apply_id`, `preset_id`, `preset_version`, `preview_hash`, `job_ids[]`, `ranking_ids[]`, `config_ids[]`, `applied_by`, `applied_at` | `{ company_id: 1, preset_id: 1, preview_hash: 1 }` (unique); `{ company_id: 1, applied_at: -1 }` |

**Note on `match_presets` memory stub parity:** Mirror `matchRankings`, `matchRankingItems`, `matchPresets`, and `matchBatchApplies` in [docflow-next/src/lib/ecosystemStore.ts](../../../docflow-next/src/lib/ecosystemStore.ts) so unit tests run identically in stub mode.

## 6. Trust Boundaries & Data Flow

```mermaid
flowchart TD
  subgraph TB1[TB1: Browser / Untrusted Client]
    UI[MatchConfigModal / MatchExplainDrawer / Matches Tab]
  end

  subgraph TB2[TB2: Auth & RBAC Gateway]
    AUTH[requireRequestContext + assertRole + uniform 404]
  end

  subgraph TB3[TB3: Validation & Guardrails]
    ZOD[Strict 5-key Zod + sum=100 + proto-key block]
    GRD[guardrails.ts: protected attrs + proxies + PII sanitize]
  end

  subgraph TB4[TB4: Deterministic Pure Engine]
    ENG[engine.ts: 5-factor score + largest-remainder + gaps + confidence]
    HASH[previewHash.ts: canonical SHA-256 preview_hash]
    CAP[MAX_SYNC_RANKING_TALENTS pool cap CF-3]
  end

  subgraph TB5[TB5: Transactional Persistence Mongo rs0]
    TX[withTransaction required]
    MC[(match_configs v1 baseline + vN)]
    MR[(match_rankings + match_ranking_items immutable)]
    MP[(match_presets + match_batch_applies replay guard)]
    AU[(audit_logs fail-closed CF-6)]
  end

  subgraph TB6[TB6: Legacy & Chat LTM Boundary]
    LEG[matchAtsForJob / 8-key default GET /matches]
    LTM[(match_results untouched)]
  end

  subgraph TB7[TB7: Read-Only AI Agent]
    AGT[job_matches / optional job_match_explain read-only]
  end

  UI -->|HTTPS + JSON| AUTH
  AUTH -->|401/403/404 fail closed| UI
  AUTH --> ZOD --> GRD
  GRD -->|422 + suggestion_pt| UI
  GRD --> CAP --> ENG --> HASH
  HASH -->|Side-effect-free preview| UI
  HASH -->|confirmed=true + preview_hash + expected_version| TX
  TX --> MC
  TX --> MR
  TX --> MP
  TX --> AU
  MR -.->|Read-only explain| AGT
  LEG -.->|Untouched parity| UI
  LTM -.->|Isolated chat shortlists| AGT
```

## 7. API Contract Table

| Method & Route | Auth / RBAC | Behavior & Contract | Status Codes | Audit Action |
| --- | --- | --- | --- | --- |
| `GET /api/jobs/[jobId]/match-config` | Authenticated (`company_id` + job exists) | Active config (returns baseline `v1` defaults if none saved). | `200`, `401`, `404` | — |
| `PUT /api/jobs/[jobId]/match-config` | `admin`, `recruiter` | Save new immutable config version (materializes `v1` baseline on first save, `expected_version`, `note`, optional `preset_id`, optional `recalculate` + `preview_hash`). | `200`, `400`, `401`, `403`, `404`, `409`, `422` | `match_config.updated` (critical) |
| `GET /api/jobs/[jobId]/match-config/history` | Authenticated | Paginated config version history with provenance (`?limit=&before_version=`). | `200`, `401`, `404`, `422` | — |
| `POST /api/jobs/[jobId]/match-config/preview` | `admin`, `recruiter` | Side-effect-free diff preview for proposed weights + canonical `preview_hash`. | `200`, `400`, `401`, `403`, `404`, `422` | — |
| `GET /api/jobs/[jobId]/matches` | Authenticated | Default (no `explain=1`): untouched legacy 8-key payload. With `?explain=1`: latest immutable ranking snapshot (or computed preview) with factors, gaps, missing skills, confidence, deltas. | `200`, `401`, `404`, `422` | — |
| `POST /api/jobs/[jobId]/matches/recalculate` | `admin`, `recruiter` | Compute and persist new immutable `match_rankings` + `match_ranking_items` snapshot using active config (bounded by `MAX_SYNC_RANKING_TALENTS`). | `201`, `401`, `403`, `404`, `422` | `match_ranking.recalculated` (critical) |
| `GET /api/jobs/[jobId]/matches/history` | Authenticated | Paginated list of immutable ranking headers (`?limit=&before_version=`). | `200`, `401`, `404`, `422` | — |
| `GET /api/jobs/[jobId]/matches/explain/[talentId]` | Authenticated | Detailed explanation for one candidate on latest or specified `?ranking_id=`. | `200`, `401`, `404`, `422` | — |
| `GET /api/match-presets` | Authenticated | List company-scoped active presets (`?include_archived=1` for `admin`). | `200`, `401` | — |
| `POST /api/match-presets` | `admin`, `recruiter` (`is_default`: `admin` per `D5`) | Create company-scoped preset with strict weights & guardrail checks. | `201`, `400`, `401`, `403`, `409`, `422` | `match_preset.created` (critical) |
| `GET /api/match-presets/[presetId]` | Authenticated | Fetch single preset (`404` uniform cross-tenant). | `200`, `401`, `404` | — |
| `PATCH /api/match-presets/[presetId]` | `admin`, `recruiter` (`is_default`: `admin` per `D5`) | Update preset (bumping `version`, `expected_version` optimistic check). | `200`, `400`, `401`, `403`, `404`, `409`, `422` | `match_preset.updated` (critical) |
| `DELETE /api/match-presets/[presetId]` | `admin`, `recruiter` | Soft-archive preset (`archived_at`, `archived_by`). | `200`, `401`, `403`, `404` | `match_preset.archived` (critical) |
| `POST /api/match-presets/[presetId]/preview-batch` | `admin`, `recruiter` | Side-effect-free batch diff preview for `1..50` deduped non-closed jobs + canonical `preview_hash`. | `200`, `400`, `401`, `403`, `404`, `422` | — |
| `POST /api/match-presets/[presetId]/apply-batch` | `admin`, `recruiter` | Transactional all-or-nothing batch apply requiring `{ confirmed: true, preview_hash, job_ids }`, replay guard (`409`). | `200`, `400`, `401`, `403`, `404`, `409`, `422` | `match_preset.batch_applied` (critical) |

**No `PUT`, `PATCH`, or `DELETE` routes exist for `match_rankings` or `match_ranking_items`.**

## 8. UI Component Architecture

- **`docflow-next/src/components/MatchConfigModal.tsx`** (replaces inline modal in [docflow-next/src/app/page.tsx](../../../docflow-next/src/app/page.tsx#L1131-L1161)):
  - Tabs inside modal: **Pesos**, **Presets**, **Preview**, **Histórico**, **Aplicar em lote**.
  - Strict blue/green/gray hierarchy (**never red for weights**); displays exact sum and delta (`+X` / `-X` when `!== 100`).
  - Sends `expected_version`, optional sanitized `note`, and optional `recalculate: true`.
  - Protected-attribute/proxy errors show calm neutral PT-BR `suggestion_pt` guidance.
  - Batch apply requires running `preview-batch` first, shows per-job deltas, and gates submit behind an **explicit unchecked confirmation checkbox** + `preview_hash`.
  - Supports `AbortController`, Escape-to-close, focus trapping, ARIA roles/labels, and `prefers-reduced-motion`.
- **`docflow-next/src/components/MatchExplainDrawer.tsx`**:
  - Slide-over drawer displaying candidate `score`, `rank` + `rank_delta`, `score_delta`, `confidence` badge (`high`/`medium`/`low` + `present_signals`/`missing_signals`), 5 factor contribution bars (summing exactly to `score`), verifiable non-PII `evidence[]`, `missing_skills[]`, `gaps` (`seniority_gap`, `location_mismatch`, `data_gaps`), weights snapshot, `algorithm_version`, and decision-support LGPD notice (`L1`).
  - Keyboard/ARIA accessible with `prefers-reduced-motion`.
- **`docflow-next/src/app/page.tsx`** (minimal wiring):
  - Wire `MatchConfigModal` from `Matches` and `Vagas` tabs.
  - Upgrade `Matches` tab to request `?explain=1`, display rank/score deltas, confidence pill, `Recalcular matches` button, snapshot version switcher, and click-to-open `MatchExplainDrawer`.

## 9. File Map

### New Files
- `docflow-next/src/lib/matching/schemas.ts`
- `docflow-next/src/lib/matching/guardrails.ts`
- `docflow-next/src/lib/matching/engine.ts`
- `docflow-next/src/lib/matching/previewHash.ts`
- `docflow-next/src/lib/matching/rankings.ts`
- `docflow-next/src/lib/matching/presets.ts`
- `docflow-next/src/app/api/jobs/[jobId]/match-config/preview/route.ts`
- `docflow-next/src/app/api/jobs/[jobId]/match-config/history/route.ts`
- `docflow-next/src/app/api/jobs/[jobId]/matches/recalculate/route.ts`
- `docflow-next/src/app/api/jobs/[jobId]/matches/history/route.ts`
- `docflow-next/src/app/api/jobs/[jobId]/matches/explain/[talentId]/route.ts`
- `docflow-next/src/app/api/match-presets/route.ts`
- `docflow-next/src/app/api/match-presets/[presetId]/route.ts`
- `docflow-next/src/app/api/match-presets/[presetId]/preview-batch/route.ts`
- `docflow-next/src/app/api/match-presets/[presetId]/apply-batch/route.ts`
- `docflow-next/src/components/MatchConfigModal.tsx`
- `docflow-next/src/components/MatchExplainDrawer.tsx`
- `docflow-next/src/__tests__/matchFairnessAndGuardrails.test.ts`
- `docflow-next/src/__tests__/matchConfigsAndBatchBounds.test.ts`
- `docflow-next/src/__tests__/matchSnapshotImmutability.test.ts`
- `docflow-next/src/__tests__/matchPresetBatchSecurity.test.ts`
- `docflow-next/src/__tests__/matchEvidenceSafety.test.ts`
- `docflow-next/src/__tests__/matchTenantIsolation.test.ts`
- `docflow-next/e2e/match.spec.ts`

### Modified Files
- `docflow-next/src/lib/security/audit.ts` (fix `CF-6`: forbid/ignore `DOCFLOW_AUDIT_STRICT=0` in `NODE_ENV=production`).
- `docflow-next/src/lib/db/migrations.ts` (append `PHASE3_MIGRATIONS` `003_phase3_explainable_matches` to `ALL_MIGRATIONS`).
- `docflow-next/src/lib/db/mongo.ts` (mirror Phase 3 indexes in `ensureCoreIndexes`).
- `docflow-next/src/lib/ecosystemStore.ts` (add memory-stub parity collections).
- `docflow-next/src/lib/matchConfigs.ts` (`CF-1` `getJob`, `CF-5` baseline `v1`, `CF-4` guardrails, provenance fields, optional `recalculate` + `preview_hash`).
- `docflow-next/src/app/api/jobs/[jobId]/match-config/route.ts` (wire new error types & `404` uniform handling).
- `docflow-next/src/app/api/jobs/[jobId]/matches/route.ts` (add `?explain=1` branch preserving untouched default 8-key response).
- `docflow-next/src/app/page.tsx` (minimal integration of `MatchConfigModal` and `MatchExplainDrawer`).
- `docflow-next/src/__tests__/migrationsAndTransactions.test.ts` (expect `['001', '002', '003']`).
- `docflow-next/src/__tests__/authIsolation.test.ts` (seed `JOB_SHARED` fixture before `saveMatchConfigRoute` test per `CF-1`/`D5`).
- `docflow-next/src/__tests__/concurrency.test.ts` (seed `JOB_CONC_1` fixture and expect baseline `v1` + `v2` history length `2` per `CF-1`/`CF-5`/`D5`).

## 10. Trade-Offs, Risks & Rollback

- **Separate `match_rankings` vs reusing `match_results`:** slight collection count increase in exchange for zero risk of breaking chat LTM shortlists (`ltm.ts`) and clean immutable append-only indexing.
- **Sync pool cap (`MAX_SYNC_RANKING_TALENTS=1000`):** protects request latency and MongoDB transactions now; larger pools will migrate to Fase 7 async Redis workers without changing snapshot schemas.
- **Largest-remainder rounding:** guarantees displayed factor contributions sum *exactly* to the displayed total score (critical for recruiter trust and LGPD explanations) with at most ±1 integer rounding difference per factor.
- **Rollback:**
  - Migration `003` is purely additive (new collections and indexes; zero destructive changes to `talents`, `jobs`, `match_results`, or `PHASE1`/`PHASE2` migrations).
  - UI/route rollback leaves existing `matchAtsForJob` and default 8-key `GET /api/jobs/[jobId]/matches` untouched.
  - Because `match_rankings` and `match_configs` are versioned, rolling back a bad weight change is simply saving a new version copying a prior version's weights (preserving full audit trail).
