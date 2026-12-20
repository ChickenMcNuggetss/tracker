# Backend sync: staged implementation plans

The [MVP launch plan](../mvp-launch-status.md) now controls release scope, architecture decisions and acceptance criteria. The owner authorized simplifying earlier technical prescriptions to minimize new code while preserving maintainable boundaries and data safety. These six stage checklists and the [original implementation plan](/Users/karinaibragimova/Desktop/papka/tracker/backend-sync-implementation-plan.md) provide implementation detail where compatible with that scope. Preserve stored data and deployed contracts; update affected contracts and checks together when simplifying unshipped behavior. The original repository findings date from 2026-10-24; recheck affected code before implementing a stage.

## Implementation order

| Stage | Outcome | Dependencies | Original roadmap tasks |
| --- | --- | --- | --- |
| [1. Backend foundation](/Users/karinaibragimova/Desktop/papka/tracker/docs/plans/backend-sync/01-backend-foundation.md) | Decisions, API contracts, NestJS package and PostgreSQL schema | None | 0A, 0B, 1A |
| [2. Authentication](/Users/karinaibragimova/Desktop/papka/tracker/docs/plans/backend-sync/02-authentication.md) | Secure accounts and renewable sessions; password reset and mail deferred | 1 | 1B |
| [3. Local storage and recovery](/Users/karinaibragimova/Desktop/papka/tracker/docs/plans/backend-sync/03-local-storage-and-recovery.md) | Safe IndexedDB upgrade, transactional outbox and export/restore | 1 | 1C |
| [4. HTTPS synchronization API](/Users/karinaibragimova/Desktop/papka/tracker/docs/plans/backend-sync/04-https-sync-api.md) | Revision-checked push, paginated pull and resumable import endpoints | 1, 2 | 2A, 2B, backend part of 3A |
| [5. Angular integration and first import](/Users/karinaibragimova/Desktop/papka/tracker/docs/plans/backend-sync/05-angular-integration-and-import.md) | Account UI, coordinator, safe merge and transport transition | 2, 3, 4 | 2C, remaining 3A, 3B |
| [6. Production rollout](/Users/karinaibragimova/Desktop/papka/tracker/docs/plans/backend-sync/06-production-rollout.md) | Secure deployment, recovery procedures and verified pilot | 1–5 | 4A, 4B; follow-up boundary for 5 |

Following the numbered order is sufficient. Stages 2 and 3 have no dependency on each other; stage 4 does not require the Angular storage implementation.

Stage 5 follows the owner's sufficient-MVP scope confirmed on 2026-11-04: one sign-in/registration screen, account actions in the existing profile, safe first import, one foreground coordinator and simple conflict choices. Its [model task](stage-5-model-task.md) uses existing API and storage services. Additional sync dashboards, device management and merge editors are excluded.

## Rules shared by every stage

- Implement only the selected stage and its verification; leave later features gated.
- Keep IndexedDB as the working store and preserve offline CRUD. Never clear data because sign-in, upload or logout was attempted.
- Reuse NestJS, PostgreSQL, TypeORM, same-origin `/api/v1` and opaque cookie-based sessions. Follow the MVP ownership boundaries; avoid parallel implementations for import and ordinary sync.
- Sync period days, daily logs and cycle settings. Keep language/theme and predictions local. Preserve date/default entity IDs; use UUIDs for mutations, installations and imports.
- Preserve explicit conflicts, account-scoped ownership and idempotent retries. P2P acknowledgements are not server acknowledgements.
- Verification uses unit tests, integration tests and manual checks. No automated E2E suite or Playwright setup is included.
- Follow [AGENTS.md](/Users/karinaibragimova/Desktop/papka/tracker/AGENTS.md), including its test-failure procedure and prohibition on `rm`/`rmdir`.

At each handoff, record completed work, verification results, remaining decisions and migration/rollback notes. These documents are implementation checklists, not evidence of completed implementation. The launch plan's release gate supersedes conflicting historical defaults and scope requirements.
