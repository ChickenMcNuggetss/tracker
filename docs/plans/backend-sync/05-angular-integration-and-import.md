# Stage 5: Angular integration and first-sign-in import

**Outcome:** users can opt into account sync, safely merge existing local data and continue editing offline.

**Depends on:** stages 2, 3 and 4. **Next:** stage 6.

**Reference:** [full plan](/Users/karinaibragimova/Desktop/papka/tracker/backend-sync-implementation-plan.md), sections 7.3–7.7, 8–10 and 13.1/13.3. Keep network sync gated until both checkpoints below are complete.

## Checkpoint A: Account UI and coordinator

- [ ] Add lazy registration, sign-in and reset pages, session management and account deletion UI. Use reactive forms, OnPush, signals and EN/RU translations.
- [ ] Add typed API models/client, response validation, API-scoped CSRF/error interceptors and asynchronous session restoration. Do not block local bootstrap or put an online-auth guard on calendar/home CRUD.
- [ ] Connect the outbox to a single-flight coordinator with cross-tab locking, stale-response protection and durable retries. Trigger after local commits, sign-in, startup, reconnection hints, focus and visible-app polling.
- [ ] Determine reachability from request outcomes; preserve work on failure/401 and retry transient errors with exponential jitter. Handle pending offline logout before restoration or upload.
- [ ] Apply pull pages and cursors atomically. Keep optimistic pending edits separate from canonical shadows; do not blindly rebase later edits over another device's revision.
- [ ] Show offline/pending/syncing/synchronized/failed/conflict status, progress and manual retry. Recompute predictions after relevant remote writes without sending the cache back.

## Checkpoint B: Merge and transport transition

- [ ] Before first merge, show the destination account, local counts, backup and continue-locally options. Block mismatched account binding.
- [ ] Disconnect PeerJS and await local writes before freezing a manifest from actual tables plus legacy deletion/conflict evidence. Persist import/item/mutation UUIDs and a journal checkpoint before upload.
- [ ] Stage server records for comparison. Preserve current rows/candidates; merge by date/default identity, using identical-value noops and explicit review for differing values or unbased deletion intent.
- [ ] Upload resumable batches. Mark items acknowledged only after committed server outcomes are stored locally. Retry unchanged IDs; preserve new edits as dependent work after the snapshot checkpoint.
- [ ] Provide conflict editing and invalid-record correction/exclusion with durable resolution links. Complete only reconciled imports; never clear data merely because upload was attempted.
- [ ] Permanently prevent legacy P2P application paths from writing account-bound data, even while signed out. Keep anonymous legacy behavior separate during transition.
- [ ] Handle old tabs/service workers, 426, epoch changes and explicit update/reload safely. Cache essential translations; exclude `/api/**` from worker/fallback handling.

## Likely files/modules

Proposed `src/app/core/auth/`, `core/api/`, coordinator/import/conflict services and auth pages. Existing `app.config.ts`, `app.routes.ts`, sync state/panel, profile, prediction/update services, `ngsw-config.json` and EN/RU translations.

## Verification and completion

Unit tests cover coordinator retries, no overlap, account changes, lost ACKs, successor edits and P2P gating. Manually verify first import, additional data in an existing account, interrupted import, related date records, duplicates and legacy deletions. Confirm offline CRUD, different-account protection, accessible conflict review, AXE/keyboard behavior and old-client update handling. No automated browser suite is required.

## Migration and rollback

Keep recovery exports and rejected/conflicting candidates. The kill switch pauses HTTPS while preserving local CRUD/outbox. Do not downgrade IndexedDB or reactivate incompatible P2P rules on a bound dataset. No production opt-in until migration and recovery checks pass.
