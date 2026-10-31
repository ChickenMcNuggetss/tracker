# Stage 1 review — 2026-10-28

## Checkout and baseline

- Angular packages remain at locked core 22.0.2, CLI 22.0.3, TypeScript 6.0.3, Dexie 4.4.2, PeerJS 1.5.5 and Vitest 4.1.6. Routes remain lazy standalone onboarding, home, calendar and profile pages. No account route or network guard was added.
- The actual IndexedDB name is `TrackerApp` at v4 with ten stores. The `TRACKER_DB_NAME='tracker-db'` constant is misleading for current releases. No IndexedDB file was edited.
- Before this work, the working tree contained only untracked `backend-sync-implementation-plan.md` and `docs/plans/backend-sync/` planning documents. They were left in place.
- Untouched frontend baseline: `tsc --noEmit -p tsconfig.app.json` passed. `npm run build` exited 134 immediately after `Building...`, with no diagnostic. `npm run test:run` passed 74 and failed 13 of 87 tests. Failures were existing stale select/select-option setup, obsolete day-details `dateLabel`, and missing `TranslateService` in calendar, log-overlay and home-card specs. The human developer had no additional context and asked to record these as baseline; see `AGENTS.md`. No frontend repair was attempted.

## Decisions and unresolved choices

| Topic | Stage 1 position |
| --- | --- |
| Hosting and origin | Same-origin `/api/v1` behind a trusted reverse proxy remains the architecture. The production host, region, data residency, and reachability from target networks have not been chosen. Production startup requires a concrete HTTPS `APP_ORIGIN`/`PUBLIC_APP_URL` and trusted proxy CIDRs. |
| Transactional mail | Production startup requires SMTP settings and sender identity. Provider, deliverability, and reset-link domain remain unchosen; no email or account flow is exposed in Stage 1. |
| Sessions | Human confirmed the proposed 30-minute idle lease and 30-day absolute lifetime. They are validated configuration defaults; actual session issuance/renewal belongs to Stage 2. |
| Onboarding | Human confirmed retaining the existing cycle-settings guard until product review. Account bootstrap/import must later finish locally before setup decisions. |
| Historical IndexedDB | Source-derived synthetic schema fixtures are in `backend/test/fixtures/indexeddb-v1.json`, `indexeddb-v2.json`, and `indexeddb-v3.json`. V1 used `tracker-db`; v2/v3 used `TrackerApp`. These are release-source fixtures, not captured installed-browser databases. Real anonymized browser exports and upgrade tests remain a migration release gate. |

## Contract confirmed for later stages

- Only `periodDay`, `cycleSettings`, and `logEntry` are synced. The first and third use a real `YYYY-MM-DD` date key; settings use `default`. Predictions, profile theme/language and P2P metadata remain local.
- Installation, mutation, import, import item, account and session identifiers are UUIDs. Authenticated user identity comes from the server session, never a request `userId`. Repositories require `AccountScope` plus a transaction `EntityManager` and include `user_id` in every lookup.
- Server revisions are PostgreSQL `bigint`, transported as nonnegative decimal strings, with a single per-account counter row locked through each future push transaction. Client timestamps are provenance only. The TypeScript contract and generated OpenAPI schemas are under `backend/src/contracts/` and `backend/openapi/`.
- Errors use `{error:{code,message,requestId,retryable,details?}}` with allowlisted details, no submitted health content. API v1 limits: 100 mutations, 256 KiB request, 24 KiB per mutation, 200 pull items, 512 KiB pull response, 3 MiB push response, 16 KiB auth bodies, 16 KiB UTF-8 log notes. `PushEnvelopeDto` validates nested request shapes and mutation size; endpoint handlers in later stages must enforce configured limits and response size before processing.
- The full push/pull JSON shapes, import lifecycle, CSRF/session behavior and endpoint inventory remain as specified in sections 5, 7 and 9 of the full plan. OpenAPI currently exposes health operations and v1 sync component schemas; it must grow with actual routes in later stages.

## Schema review

- Composite `(user_id,date_key)` primary keys forbid duplicate daily period markers and log entries. Settings have one row per user with `entity_id='default'`. A record can share a date across the period/log tables and across different users. SQL `date` plus API real-date validation protects keys.
- A deletion updates the existing row with a new revision and `deleted_at`; log/settings health fields become null. The primary key prevents a later blind create from reviving a tombstone. Future services must require exact expected revision for update/delete/restore and use the locked account counter for all writes. The integration fixture tests stale revision predicates and the deletion fence.
- `mutation_receipts` persist outcomes and optional import item identity, account-scoped resolution links, disposition, reason and timestamp. The partial unique import-item index permits one original receipt per item; resolution receipts link to the original without reusing the item key. `imports` constrain nonnegative counts, their sum, the expected ceiling and completion. The second migration makes import manifests and receipt identities immutable, and prevents changing a final disposition. Future push/import services must update receipts and counts together under the account transaction; a relational CHECK cannot prove cross-table count equality by itself.
- No server table stores predictions, theme/language, P2P history or arbitrary health JSON. Account-owned tables have cascading user FKs; domain and receipt attribution has composite device FKs. Session revocation does not delete a device row still referenced by data.
- Both migrations are additive and `synchronize:false`. Neither has a destructive `down`. Their tables remain compatible with rolling application code back to the pre-backend Angular app because that app never reads them.

## Verification

- Backend `npm run typecheck`, `npm run build`, `npm run contracts:generate`, `npm run test:config`, and `npm run test:contracts` pass under Node 24.17.0.
- PostgreSQL 17 integration check passes: migrations, duplicate daily/singleton keys, cross-account ownership, active log constraints, stale revision predicates, tombstone fencing, immutable receipt/manifest identity, import linkage and counters, and transaction rollback. `migration:show` reports both migrations applied.
- With a migrated database, both health routes return 200. With an unavailable database, liveness returns 200 and readiness returns a standard 503 error. Oversized JSON gets the standard 413 envelope; auth bodies have the 16 KiB limit; compressed request bodies get 415. Production configuration without required secrets/DB fails startup validation.
