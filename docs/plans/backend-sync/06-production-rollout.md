# Stage 6: Production readiness and rollout

**Outcome:** a small, observable deployment with verified recovery and an opt-in release.

**Depends on:** stages 1–5. This is the first production account-sync release gate.

**Reference:** [full plan](/Users/karinaibragimova/Desktop/papka/tracker/backend-sync-implementation-plan.md), sections 12–16.

## Tasks

- [ ] Deploy one NestJS application and PostgreSQL behind HTTPS, preferably through the app's origin. Route `/api/**` before SPA fallback; configure trusted proxy hops, cookie/CORS/CSRF rules, security headers, connection pools and request limits.
- [ ] Provision secrets outside source control, validate required environment values and disable sensitive body/SQL-parameter logging. Expose minimal liveness/readiness and support graceful shutdown.
- [ ] Verify API DNS/TLS/HTTPS and transactional mail from target networks, including Russia. Do not equate HTTPS transport with guaranteed regional reachability.
- [ ] Run reviewed migrations as a controlled deployment step. Establish encrypted backups/PITR, the planned retention policy and a restore runbook. Verify session invalidation and sync epoch rotation after restore.
- [ ] Verify account deletion across all owned records and a restricted deletion ledger that prevents restoration of deleted accounts from backups. Explain local-device and backup-retention limits accurately.
- [ ] Monitor request latency, failure/retry rates, conflicts, import counts and storage growth without health content, passwords, tokens or raw identifying metric labels.
- [ ] Confirm actual password-reset delivery, accessibility, supported client/schema behavior and recovery export. Launch a small opt-in pilot with a switch that pauses HTTP sync without disabling local edits.
- [ ] Record completed stage results and operator runbooks. Keep unresolved baseline problems visible rather than claiming unrun checks passed.

## Likely files/modules

Deployment/proxy configuration, `backend/.env.example`, operations/runbook documentation, backup procedures, supported CI configuration and feature flags. The provider-specific files are selected after the hosting decision; do not invent a pre-existing deployment platform.

## Verification and completion

Run focused frontend/backend unit tests, real PostgreSQL integration tests, TypeScript checks and production builds. Follow AGENTS.md for failures. Manually verify accessibility and these six acceptance cases:

1. Existing offline data survives registration/import and appears on a second device.
2. Offline edits persist through reload and reach another device after reconnecting.
3. Interrupted import/push/pull retries without duplicates, skipped records or data loss.
4. Concurrent edits and delete/update races follow the documented review policy.
5. Changing request IDs cannot expose or alter another user's records.
6. Backend unavailability leaves cached-app local CRUD usable.

Also perform deployment smoke checks, a backup restore rehearsal, old-client upgrade checks and privacy-log inspection. Automated E2E infrastructure is excluded.

## Migration and rollback

Back up before migrations; retain compatible database/schema readers. Roll back application or proxy changes independently where possible. Pausing sync must preserve outbox, account binding, receipts and tombstones. Restoring a backup requires the deletion ledger, revoked sessions and rotated epochs before traffic resumes.

## Deferred work

After a successful pilot: email verification if still deferred, communicated PeerJS removal, and measured retention/conflict improvements. Password reset is mandatory before launch. Social login, multi-account browser workspaces, automatic field merges, tombstone GC, WebSockets and other infrastructure remain outside this release.
