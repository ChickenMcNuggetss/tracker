# Stage 1: Backend foundation

**Outcome:** a buildable NestJS package, reviewed PostgreSQL schema and stable contracts for later stages.

**Depends on:** nothing. **Next:** stages 2 and 3.

**Reference:** [full plan](/Users/karinaibragimova/Desktop/papka/tracker/backend-sync-implementation-plan.md), sections 2–4, 6, 9, 11 and 12. The exact fields and JSON shapes remain defined there.

## Tasks

- [x] Recheck current Angular/package versions, routes, database schema and working-tree changes. Record baseline typecheck/build/unit-test results and distinguish existing failures from new ones.
- [ ] Resolve hosting/origin, transactional mail, session-policy and onboarding decisions. Recover supported older IndexedDB schema fixtures. Document unresolved decisions without inventing behavior. Session/onboarding defaults are confirmed and source-derived fixtures are recovered; production host/mail provider and installed-browser fixtures remain open in the [Stage 1 review](stage-1-review.md).
- [x] Confirm the shared contracts: three synced entity kinds; date/default keys; UUID mutation/installation/import IDs; bigint revisions as strings; server-owned user identity; standard errors and API limits.
- [x] Create a separate `backend/` NestJS package with its own TypeScript configuration, dependency lockfile and scripts. Leave Angular under its existing `src/` structure.
- [x] Configure PostgreSQL and TypeORM with reviewed migrations and `synchronize:false`. Add users, devices, sessions, account tokens, account sync state, three domain tables, mutation receipts, imports and rate-limit buckets using section 6.2, including resolution/disposition fields.
- [x] Add account-scoped keys, foreign keys, uniqueness, validation constraints and revision indexes. Provide repositories that accept a trusted user scope and transaction manager.
- [x] Add validated environment configuration, a secret-free `.env.example`, request IDs, error filtering, DTO validation and payload limits. Make production configuration fail closed.
- [x] Add `/api/v1/health/live` and `/api/v1/health/ready`. Establish OpenAPI/typed-contract generation for later Angular integration. Optionally add local PostgreSQL Compose without requiring Docker for Angular.

## Likely files/modules

Proposed paths: `backend/package.json`, `backend/tsconfig.json`, `backend/src/main.ts`, `backend/src/app.module.ts`, `backend/src/database/`, `backend/src/config/`, `backend/src/common/`, `backend/src/health/`, `backend/.env.example` and optional `backend/compose.yaml`. Update root scripts or documentation only where needed to run the separate backend.

## Verification and completion

- Backend typecheck/build and configuration validation pass; readiness distinguishes unavailable DB from a healthy process.
- Real PostgreSQL integration checks exercise migrations, unique daily/singleton keys, ownership constraints and transaction rollback.
- Schema/contract review covers duplicate logical records, stale revisions, deletion fences and import disposition accounting before later services depend on them.
- Record the existing frontend baseline using the repository's test-failure procedure; do not expand this task into unrelated repairs.

## Migration and rollback

Use additive schema changes and a controlled migration command. Keep application code rollback-compatible with the new tables; do not run destructive down-migrations against user data. This stage does not alter IndexedDB or enable account synchronization.
