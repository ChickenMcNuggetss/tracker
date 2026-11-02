# Stage 5: Angular integration and first-sign-in import

**Outcome:** users can opt into account sync, safely merge existing local data and continue editing offline.

**Depends on:** stages 2, 3 and 4. **Next:** stage 6.

**Reference:** [MVP launch plan](../mvp-launch-status.md) controls scope and acceptance; [full plan](/Users/karinaibragimova/Desktop/papka/tracker/backend-sync-implementation-plan.md), sections 7.3–7.7, 8–10 and 13.1/13.3, supplies compatible implementation detail. Keep network sync gated until both checkpoints below are complete.

## Checkpoint A: Account UI and coordinator

- [ ] Add lazy registration and sign-in pages, current-session sign-out and account deletion UI. Defer reset pages, mail infrastructure and the all-sessions management screen; keep existing backend implementations. Explain before registration and on sign-in that password recovery is unavailable; omit the reset link. Use reactive forms, OnPush, signals and EN/RU translations.
- [ ] Add typed API models/client, response validation, API-scoped CSRF/error interceptors and asynchronous session restoration. Do not block local bootstrap or put an online-auth guard on calendar/home CRUD.
- [ ] Connect the outbox to a single-flight coordinator with cross-tab locking, stale-response protection and durable retries. Trigger after local commits, sign-in, startup, reconnection hints, focus and visible-app polling.
- [ ] Determine reachability from request outcomes. On 401 preserve work, pause sync and request sign-in. Retry transient sync errors with exponential jitter and unchanged mutation IDs; do not blanket-retry authentication POSTs. Handle pending offline logout before restoration or upload. Use the launch plan's one-day idle/30-day absolute session configuration and visible-app polling policy; do not promise closed-app synchronization.
- [ ] Apply pull pages and cursors atomically. Keep optimistic pending edits separate from canonical shadows; do not blindly rebase later edits over another device's revision.
- [ ] Show offline/pending/syncing/synchronized/sign-in-required/failed/conflict status, progress and manual retry. Use one reactive prediction service observing local inputs, including settings, restore and remote writes. Apply the launch plan's per-result validation and stale-result protection without sending predictions to the server.

## Checkpoint B: Merge and transport transition

- [ ] Before first merge, show the destination account, local counts, backup and continue-locally options. Block mismatched account binding.
- [ ] Disconnect PeerJS and await local writes before freezing a manifest from actual tables plus legacy deletion/conflict evidence. Persist import/item/mutation UUIDs and a journal checkpoint before upload.
- [ ] Stage server records for comparison. Preserve current rows/candidates; merge by date/default identity, using identical-value noops and explicit review for differing values or unbased deletion intent.
- [ ] Upload resumable batches. Mark items acknowledged only after committed server outcomes are stored locally. Retry unchanged IDs; preserve new edits as dependent work after the snapshot checkpoint.
- [ ] Provide a choice between conflict candidates, including deletion, with durable resolution links. Use the existing form for subsequent editing and invalid-record correction; allow explicit exclusion while preserving local recovery data. Defer a separate merge editor. Complete only reconciled imports; never clear data merely because upload was attempted.
- [ ] Permanently prevent legacy P2P application paths from writing account-bound data, even while signed out. Keep anonymous legacy behavior separate during transition.
- [ ] Handle old tabs/service workers, 426, epoch changes and explicit update/reload safely. Cache essential translations; exclude `/api/**` from worker/fallback handling.

## Likely files/modules

Proposed `src/app/core/auth/`, `core/api/`, coordinator/import/conflict services and auth pages. Existing `app.config.ts`, `app.routes.ts`, sync state/panel, profile, prediction/update services, `ngsw-config.json` and EN/RU translations.

## Verification and completion

Unit tests cover coordinator retries, no overlap, account changes, expired sessions, lost ACKs, successor edits, prediction invalidation and P2P gating. Manually verify first import, additional data in an existing account, interrupted import, related date records, duplicates and legacy deletions. Confirm offline CRUD, different-account protection, accessible conflict review and old-client update handling. Follow the launch plan's browser matrix and manual WCAG AA checks; AXE and new automated browser infrastructure are not required.

## Migration and rollback

Keep recovery exports and rejected/conflicting candidates. The kill switch pauses HTTPS while preserving local CRUD/outbox. Do not downgrade IndexedDB or reactivate incompatible P2P rules on a bound dataset. No production opt-in until migration and recovery checks pass.
