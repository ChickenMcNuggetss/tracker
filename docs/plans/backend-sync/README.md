# Backend sync: staged implementation plans

These six smaller plans reorganize the [full implementation plan](/Users/karinaibragimova/Desktop/papka/tracker/backend-sync-implementation-plan.md) without changing its architecture or scope. The full plan remains the reference for field-level schemas, JSON contracts, endpoint validation and conflict rules. Its repository findings date from 2026-10-24; recheck affected code before implementing a stage.

## Implementation order

| Stage | Outcome | Dependencies | Original roadmap tasks |
| --- | --- | --- | --- |
| [1. Backend foundation](/Users/karinaibragimova/Desktop/papka/tracker/docs/plans/backend-sync/01-backend-foundation.md) | Decisions, API contracts, NestJS package and PostgreSQL schema | None | 0A, 0B, 1A |
| [2. Authentication](/Users/karinaibragimova/Desktop/papka/tracker/docs/plans/backend-sync/02-authentication.md) | Secure accounts, renewable sessions and password reset | 1 | 1B |
| [3. Local storage and recovery](/Users/karinaibragimova/Desktop/papka/tracker/docs/plans/backend-sync/03-local-storage-and-recovery.md) | Safe IndexedDB upgrade, transactional outbox and export/restore | 1 | 1C |
| [4. HTTPS synchronization API](/Users/karinaibragimova/Desktop/papka/tracker/docs/plans/backend-sync/04-https-sync-api.md) | Revision-checked push, paginated pull and resumable import endpoints | 1, 2 | 2A, 2B, backend part of 3A |
| [5. Angular integration and first import](/Users/karinaibragimova/Desktop/papka/tracker/docs/plans/backend-sync/05-angular-integration-and-import.md) | Account UI, coordinator, safe merge and transport transition | 2, 3, 4 | 2C, remaining 3A, 3B |
| [6. Production rollout](/Users/karinaibragimova/Desktop/papka/tracker/docs/plans/backend-sync/06-production-rollout.md) | Secure deployment, recovery procedures and verified pilot | 1–5 | 4A, 4B; follow-up boundary for 5 |

Following the numbered order is sufficient. Stages 2 and 3 have no dependency on each other; stage 4 does not require the Angular storage implementation.

## Rules shared by every stage

- Implement only the selected stage and its verification; leave later features gated.
- Keep IndexedDB as the working store and preserve offline CRUD. Never clear data because sign-in, upload or logout was attempted.
- Use NestJS, PostgreSQL and TypeORM; same-origin `/api/v1`; opaque cookie-based server sessions. Do not substitute a different architecture while splitting the work.
- Sync period days, daily logs and cycle settings. Keep language/theme and predictions local. Preserve date/default entity IDs; use UUIDs for mutations, installations and imports.
- Preserve explicit conflicts, account-scoped ownership and idempotent retries. P2P acknowledgements are not server acknowledgements.
- Verification uses unit tests, integration tests and manual checks. No automated E2E suite or Playwright setup is included.
- Follow [AGENTS.md](/Users/karinaibragimova/Desktop/papka/tracker/AGENTS.md), including its test-failure procedure and prohibition on `rm`/`rmdir`.

At each handoff, record completed work, verification results, remaining decisions and migration/rollback notes. The original plan is unchanged; these documents are implementation checklists, not a fresh repository audit or completed implementation.
