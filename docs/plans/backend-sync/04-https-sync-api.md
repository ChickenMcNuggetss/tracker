# Stage 4: HTTPS synchronization and import API

**Outcome:** an authenticated, idempotent API for current-state synchronization and resumable imports.

**Depends on:** stages 1 and 2. **Next:** stage 5, together with stage 3.

**Reference:** [MVP launch plan](../mvp-launch-status.md) controls scope and acceptance; [full plan](/Users/karinaibragimova/Desktop/papka/tracker/backend-sync-implementation-plan.md), sections 6–9 and 13.2, supplies existing contract detail. Reuse implemented contracts; simplify unshipped behavior only with corresponding contract and verification updates.

## Tasks

- [x] Implement `GET /sync/state`, `POST /sync/push` and `GET /sync/pull` under `/api/v1`. Enforce the authenticated account and session's installation association on every operation.
- [x] Lock the account sync-state row and allocate revisions within the transaction that writes entities and receipts. All mutation paths share this boundary; a free-running sequence is not a commit-order guarantee.
- [x] Support create/update/delete/restore with expected revisions. Exact identical content may be a noop; differing stale edits and delete/update races require explicit conflict review. Clear deleted content but retain compact tombstones.
- [x] Deduplicate `(userId,mutationId)` using a canonical request hash. Persist accepted, noop, conflicting and rejected outcomes. Reusing an ID for different content is an error, including during import.
- [x] Commit each batch's accepted independent changes and terminal outcomes atomically. Enforce one mutation per entity per batch, ≤100 items and ≤256 KiB request bytes; bound push results to 3 MiB.
- [x] Implement signed account/epoch/range cursors and latest-state pull pages capped at 200 items/512 KiB. A row moved beyond the current range must appear in a later range. Do not mistake the push head for a consumed pull cursor.
- [x] Implement bootstrap from cursor zero, epoch mismatch and schema/protocol incompatibility responses. Keep compact tombstones and receipts for account lifetime in v1.
- [x] Implement `/imports`, `/imports/:importId` and `/imports/:importId/complete`. Persist immutable manifests, count unique items, link corrected/resolved mutations and record deliberate exclusions. An unresolved/rejected item cannot silently count as uploaded.
- [x] Use one transactional mutation handler for ordinary push and import. Keep import progress bookkeeping separate from entity validation, ownership, revision checks and idempotency; do not duplicate those rules.
- [x] Enforce the launch plan's pilot capacity limits and configurable pause of registration/sync writes. Return a distinguishable non-transient quota result; preserve reads, export and deletion.
- [x] Apply standard validation/errors, rate limits and redacted metrics; never expose another account's content in a conflict response.

## Likely files/modules

Proposed: `backend/src/tracker/`, `backend/src/sync/`, `backend/src/imports/`, cursor utilities, transaction-scoped repositories, receipt entities and OpenAPI definitions. No parallel online-only domain CRUD API that bypasses sync rules.

## Verification and completion

**Status: local API verification completed (2026-11-04).** [The work report](stage-4-work-2026-11-02.md) records the tested boundaries, recovery path and remaining release work. The agreed import contract commits each batch separately and verifies the manifest only at completion. Stage 5 must implement the documented client recovery flow. Production still rejects the sync flag; Stage 3 device/offline/accessibility work, the real proxy chain and operational release checks remain open.

Use unit tests and real PostgreSQL integration tests for repeated delivery, hash mismatch, concurrent revisions, both delete/update orders, tombstone restore, batch rollback and response loss. Verify import retry/disposition counts, foreign-account IDs/cursors, bigint serialization and pagination while rows change beyond the current range. Inject interruptions before commit and after commit/before response.

The API is complete when retries do not duplicate changes, stale writes preserve conflicts, ownership cannot be bypassed and draining pull ranges converges.

## Migration and rollback

Keep endpoints gated for production until the frontend migration is ready. Preserve receipts/tombstones across redeployments. A database restore requires session invalidation and epoch rotation before clients resume. Do not purge metadata or change conflict rules as part of routine rollback.
