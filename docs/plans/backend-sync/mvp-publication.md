# MVP publication

**Outcome** — a published MVP with account sync enabled and verified using test accounts.

Implementation closes at stage 5. This publication proceeds without user invitations. Complete the documented pilot and recovery checks before inviting users.

**Reference:** [MVP launch plan](../mvp-launch-status.md) controls scope, operational targets and the release gate. The [full plan](/Users/karinaibragimova/Desktop/papka/tracker/backend-sync-implementation-plan.md), sections 12–16, supplies compatible implementation detail; historical recovery/retention defaults are superseded.

## Publication checklist

- [x] Deploy the backend and apply migrations to the selected PostgreSQL database. Set `NODE_ENV=production`, `AUTH_ENABLED=true`, `SYNC_API_ENABLED=true` and `MAIL_TRANSPORT=disabled`. Use the production security settings in the MVP plan.
- [x] Route `/api/v1/*` on the Netlify origin to the hosted backend before the SPA catch-all. Build and publish the frontend against that route.
- [x] Verify readiness, login and sync of a synthetic record between two browser profiles on the published URL. Record the deployment URL and commit.

Render deploy `529b184` is live at [tracker-mvp-api.onrender.com](https://tracker-mvp-api.onrender.com). The [readiness route](https://tracker-mvp-api.onrender.com/api/v1/health/ready) returned HTTP 200 after PostgreSQL migrations. A direct API smoke test signed in to one synthetic account from two independent installations, pushed one synthetic period day and pulled it from the second installation. Replaying the same mutation kept revision 1. Both sessions signed out.

Frontend commit `c7f0848` is live at [my-period-tracker.netlify.app](https://my-period-tracker.netlify.app). Netlify published the ZIP as [deploy `6b280010efe5928677c1e9a1`](https://app.netlify.com/projects/my-period-tracker/deploys/6b280010efe5928677c1e9a1). The [same-origin readiness route](https://my-period-tracker.netlify.app/api/v1/health/ready) returned HTTP 200 and JSON from Render.

On the published site, the first clean Chrome profile registered a synthetic account, set the cycle to 33/5, marked 20 December 2026 on the calendar and confirmed the transfer. The second clean profile signed into the same account with a separate installation ID and downloaded the data. Its IndexedDB went from zero period days to one, and its calendar showed the same date with the imported cycle settings. Both sessions signed out. The synthetic account remains in the hosted database.

## Before inviting users

- [ ] Prove the chosen free deployment can connect to PostgreSQL and start in production with `MAIL_TRANSPORT=disabled` and no SMTP credentials before full integration. Deploy one NestJS application and PostgreSQL behind HTTPS through the app's origin. Route `/api/**` before SPA fallback; configure trusted proxy hops, cookie/CORS/CSRF rules, security headers, connection pools and request limits. Verify independent client IP limits, forged forwarding headers and direct API access.
- [ ] Provision secrets outside source control, validate required environment values and disable sensitive body/SQL-parameter logging. Expose minimal liveness/readiness and support graceful shutdown.
- [ ] Verify API DNS/TLS/HTTPS from target networks, including Russia. Mail provisioning and delivery checks are deferred. Do not equate HTTPS transport with guaranteed regional reachability.
- [ ] Run reviewed migrations as a controlled deployment step. Implement encrypted daily off-database backups with seven-day retention and pre-migration copies. Verify the pilot targets of at most 24 hours of server data loss and recovery within two days; PITR is not mandatory. Record scheduler, storage, commands, failure notification and operator. Verify session invalidation and sync epoch rotation after restore.
- [ ] Verify account deletion across all owned records and a restricted deletion ledger stored outside the database being restored. Require durable ledger recording before acknowledging deletion, and verify retry after failure. Replay the ledger before exposing restored data. Explain local-device and backup-retention limits accurately.
- [ ] Use provider dashboards and content-free logs to observe failures and storage growth; do not build a separate monitoring platform. Configure quota alerts, pilot account/storage limits, zero-spend billing controls and an operator-owned pause for registration/sync writes. Never log health content, passwords, tokens or raw identifying metric labels.
- [ ] Confirm reset endpoints return 404 without token or mail side effects while mail is disabled, and UI explains that password recovery is unavailable. Confirm accessibility, supported client/schema behavior and tracker-data recovery export. Launch a small opt-in pilot with a switch that pauses HTTP sync without disabling local edits.
- [ ] Record the results and operator procedures. List outstanding checks.

## Likely files/modules

Deployment/proxy configuration, `backend/.env.example`, operations/runbook documentation, backup procedures, supported CI configuration and feature flags. The provider-specific files are selected after the hosting decision; do not invent a pre-existing deployment platform.

## Verification and completion

Run focused frontend/backend unit tests, real PostgreSQL integration tests, TypeScript checks and production builds. Follow AGENTS.md for failures. Manually verify accessibility and these six acceptance cases:

1. Existing offline data survives registration/import and appears on a second device.
2. Offline edits persist through reload and reach another device after reconnecting with a valid session; an expired session requests sign-in without losing edits.
3. Interrupted import/push/pull retries without duplicates, skipped records or data loss.
4. Concurrent edits and delete/update races follow the documented review policy.
5. Changing request IDs cannot expose or alter another user's records.
6. Backend unavailability leaves cached-app local CRUD usable.

Also perform deployment smoke checks, a backup restore rehearsal including a deleted account, old-client upgrade checks and privacy-log inspection. Use the launch plan's supported browser/PWA matrix, manual accessibility checks and explicit rules for baseline failures. Record all results against the deployed release commit. Automated E2E infrastructure is excluded.

## Migration and rollback

Back up before migrations; retain compatible database/schema readers. Roll back application or proxy changes independently where possible. Pausing sync must preserve outbox, account binding, receipts and tombstones. Restoring a backup requires the deletion ledger, revoked sessions and rotated epochs before traffic resumes.

## Deferred work

After the MVP: password recovery with a verified mail provider, email verification if still deferred, communicated PeerJS removal, and measured retention/conflict improvements. Mail provisioning and working password reset are excluded from this release by the owner's decision. Social login, multi-account browser workspaces, automatic field merges, tombstone GC, WebSockets and other infrastructure remain outside this release.
