# Tasks — `phase1-persistence-and-security`

## Ordered Implementation Checklist

- [x] **S1 — OpenSpec & Foundation Specs** (`AC-01`–`AC-16`): Create `requirements.md`, `design.md`, and `tasks.md` under `openspec/changes/phase1-persistence-and-security/`.
- [x] **S2 — Security Primitives (Batch 1)**:
  - Implement `docflow-next/src/lib/security/redact.ts` (`redactString`, `redactValue`, `safeLog`).
  - Implement `docflow-next/src/lib/auth/context.ts` (HMAC Bearer, signed proxy headers, non-prod fallbacks, prod fail-closed guard, `assertRole`, `authErrorResponse`).
  - Implement `docflow-next/src/lib/security/credentials.ts` (AES-256-GCM vault, strict 32-byte keys, AAD, rotation, revocation, envelope-stripped listing).
  - Implement `docflow-next/src/lib/security/audit.ts` (append-only `audit_logs`, transactional session support, fail-closed critical writes, admin tenant-scoped reads).
- [x] **S3 — Database Layer & Compose Replica Set (Batch 1)**:
  - Implement `docflow-next/src/lib/db/migrations.ts` (`schema_migrations`, SHA-256 checksums, `001_phase1_tenant_and_indexes` backfill + index replacement).
  - Update `docflow-next/src/lib/db/mongo.ts` (prod stub guard, `getMongoClient()`, run migrations before `ensureCoreIndexes`, canonical compound tenant indexes).
  - Implement `docflow-next/src/lib/db/transactions.ts` (topology detection via `WeakMap`, `DOCFLOW_MONGO_TRANSACTIONS=required|auto`, `withTransaction`).
  - Update `docflow-next/src/lib/db/seed.ts` (tenant-tag seeded `talents`, `jobs`, and initial `processes`).
  - Update `docker-compose.yml` (`mongo:7` replica set `rs0`, `mongo_data` volume, idempotent `rs.initiate` healthcheck, `service_healthy` dependency, env docs).
- [x] **S4 — Domain Repository Cutover (Batch 2)**: Replace remaining `ecosystemStore` usage (`processes`, `integrations`, `match_configs`) with MongoDB-backed repositories scoped by `RequestContext` and wrapped in `withTransaction` where multi-document.
- [x] **S5 — Route & Tool Tenant Scoping (Batch 2)**: Wire `requireRequestContext` and `ctx.company_id` across `/api/talents`, `/api/jobs`, `/api/documents`, `/api/chat/*`, `/api/processes`, `/api/integrations`, and agent tools; record `audit_logs` on all sensitive mutations.
- [x] **S6 — Security & Concurrency Tests (Batch 3)**: Add focused Vitest suites for `redact`, `auth/context`, `credentials` (tamper/AAD/rotate/revoke/projection), `audit` (redaction/fail-closed/RBAC), `migrations` (checksum mismatch/idempotency/backfill), `transactions` (standalone fail-closed vs `auto`), cross-tenant isolation, and concurrent writes.
- [x] **S7 — Human Validation & Smoke Tests** (verified 2026-12-23):
  - `npm run typecheck`: PASS (`tsc --noEmit`, exit 0).
  - `npm test`: PASS (`14` test files, `174/174` tests).
  - `npm run build`: PASS (`next build`, exit 0, Turbopack 16.5.1).
  - `npm run test:e2e`: PASS (`4/4` Playwright tests; run prior to type-only annotation in `src/app/api/chat/stream/route.ts`).
  - Podman Compose `rs0` smoke test: PASS (`mongo:7` replica set `rs0` PRIMARY health 1, migration `001_phase1_tenant_and_indexes` applied once, `/api/health` `ok`/`mongodb`, unauth `401`, seeded `talents`/`jobs`/`processes` `200`, `integrations` + `sync` + `runs` + `audit-logs` persisted across `restart web mongo`, cross-tenant `company_b` isolation verified `404`/`count=0`).
- [x] **S8 — Review & Roadmap Sign-Off** (approved by human maintainer on `2026-12-23`):
  - Independent review completed with all 9 findings resolved.
  - Complete validation evidence: `npm run typecheck` (exit 0), `npm test` (14/14 files, 174/174 tests), `npm run build` (exit 0), Playwright `npm run test:e2e` (4/4 on isolated `:5174`), `podman compose config` (fail-fast without `DOCFLOW_AUTH_SECRET`/`DOCFLOW_CREDENTIALS_KEY` + clean interpolation when set), Podman Compose `rs0` smoke test (restart persistence & cross-tenant isolation), and real MongoDB `rs0` Credential Vault AES-256-GCM round-trip.
  - Operational note: in `NODE_ENV=production`, browser auth requires either a signed reverse proxy (`DOCFLOW_TRUST_PROXY_HEADERS=1` + `DOCFLOW_PROXY_HMAC_SECRET`) or a Bearer-token login flow.
  - Archived under `openspec/changes/archive/phase1-persistence-and-security/`.

## Human-Run Validation Commands

From `docflow-next/`:

```bash
npm run typecheck
npm test
npm run build
npm run test:e2e
```

From repository root (Compose replica-set persistence smoke test):

```bash
# Supply non-empty DOCFLOW_AUTH_SECRET and DOCFLOW_CREDENTIALS_KEY via .env
docker compose up -d --build
docker compose ps   # confirm mongo is healthy (rs0 initialized)
# Create a test record via API, then:
docker compose restart web mongo
# Verify /api/health returns persistence: "mongodb" and the record still exists
```
