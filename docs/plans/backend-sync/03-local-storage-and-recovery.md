# Stage 3: Local storage, outbox and recovery

**Outcome:** durable offline mutations and a recoverable local dataset prepared for account sync.

**Depends on:** stage 1 contracts. **Next:** stage 5 after the API is ready.

**Reference:** [full plan](/Users/karinaibragimova/Desktop/papka/tracker/backend-sync-implementation-plan.md), sections 2.2–2.4, 6.3, 7.3, 8 and 10.3.

## Tasks

- [ ] Add the next additive Dexie version, checking whether v5 is still available. Preserve the actual database name **TrackerApp**; do not switch to the misleading `TRACKER_DB_NAME='tracker-db'` constant and create an empty store.
- [ ] Preserve existing application/P2P tables and add `accountBinding`, `serverSyncState`, `serverEntities`, `serverOutbox`, `serverConflicts`, `localImports` and `localImportItems` as specified in section 6.3.
- [ ] Extract a local mutation repository so a domain write, base lookup, outbox entry and local sequence update commit in one Dexie transaction. Keep network requests outside transactions.
- [ ] Preserve `LogEntriesService.saveEntry()`, `CycleSettingsService.saveCycleSettings()` and calendar toggle behavior. Keep profile preferences and calculated predictions out of the server journal.
- [ ] Generate UUID mutation/installation identities, retain immutable submitted payloads and keep errors in separate fields. Later same-record edits must preserve their dependency on an in-flight mutation.
- [ ] Separate confirmed server shadows from optimistic app rows. Plan atomic pull-page application with its cursor; remote writes must not create outgoing echo mutations.
- [ ] Implement versioned export, validation and restore/merge preview, including legacy tombstones/conflicts and schema metadata without credentials. Inventory actual app tables rather than relying on incomplete sync backfill.
- [ ] Add durable account/workspace binding and transport-mode checks. Prevent a different login from silently acquiring the dataset; preserve binding and unsent work after logout.
- [ ] Handle `versionchange`, blocked upgrades and storage errors visibly. Keep existing `liveQuery`/signal updates working.

## Likely files/modules

Existing: `src/app/core/db/tracker-db.ts`, `src/app/core/sync/sync-storage.service.ts`, domain services and calendar mutation calls. Proposed: a local mutation/outbox repository, backup service, account-binding store and import storage models. Keep transport orchestration out of UI components.

## Verification and completion

**Latest verification: incomplete (updated 2026-11-02).** The [detailed report](stage-3-verification-2026-11-01.md) records a P2P-service-generated conflict restored and displayed after reload with all 17 tables equal; a corrupt-file rejection also preserved all tables. Actual Chrome tabs confirmed blocked-notice clearance after the old connection closed. An installed Chrome PWA was closed and reopened twice with the local server stopped, preserving edits, preferences and the queue; the computer's network was not fully disconnected. Phone, full offline, full accessibility and screen-reader checks remain open. The owner considers the note-length restriction non-blocking.

**Status: incomplete (2026-11-01).** Browser checks on an isolated origin exercised the v2 and v3 `TrackerApp` fixtures, a synthetic v3 tombstone, recovery across reload, aborted transactions, and a blocked upgrade. A Chrome-installed production app upgraded from v4 to v5 and retained its settings. Quota errors were injected into real IndexedDB transactions; physical exhaustion is optional stress testing. The developer confirmed that the separate v1 `tracker-db` database contains only local test data. It is unsupported development history; implementing its recovery path is not a Stage 3 completion requirement. Preserve the existing local database and fixture without automatic deletion or migration. The developer requested skipping AXE; its onboarding landmark findings remain documented in AGENTS.md. Do not mark this stage complete until the required checks pass.

**Recovery scope:** export includes the current database and empty-workspace restore is supported. Merge requires the same workspace identity and refuses conflicting records; cross-workspace and account imports require the reviewed import flow. Outbox coalescing is deferred.

- Unit/service tests use the repository's mocked `db`/`liveQuery` approach and wait for signal emissions. Verify failure handling and that pulled rows do not enqueue themselves.
- Manually open supported historical IndexedDB fixtures, upgrade them and confirm records, tombstones and conflict candidates remain recoverable.
- Manually verify offline edits/reload, export→validated restore, blocked old-tab upgrade and visible quota/write failures.
- A failed local transaction must never be reported as a successful save; no account or HTTP request is needed for CRUD.

## Migration and rollback

Do not delete/rename the existing database or automatically clean up legacy stores. Roll back to a frontend that understands the new schema and can run locally; do not downgrade to an incompatible old bundle. Server delivery remains disabled until stage 5's import safeguards are complete.
