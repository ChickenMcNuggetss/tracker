# Backend synchronization implementation plan

> Scope update, 2026-11-01: the [MVP launch plan](docs/plans/mvp-launch-status.md) takes precedence over this historical proposal. Earlier technical prescriptions may be simplified to reduce new code while preserving data safety and maintainable architecture. In particular, use its session policy, prediction ownership, reduced conflict/session UI, pilot recovery targets and release gate. Existing stored data and deployed contracts still require compatible changes. The details below are reference material, not additional mandatory MVP scope.

> Mail scope update: the owner deferred password recovery and mail infrastructure beyond the MVP. Historical requirements below that make reset delivery or SMTP provisioning a launch dependency are superseded. Use `MAIL_TRANSPORT=disabled`, permit production without SMTP credentials, disable reset endpoints before token side effects and omit reset UI. Those configuration/route changes remain implementation work; tracker-data export/restore remains in scope.

Repository inspected: 2026-10-24, HEAD `52da355`. This document is the only deliverable; no application code, configuration, dependencies, or migrations were changed. Findings below come from source inspection, not a new test/build run. **Confirmed** describes the checkout; **Proposed** describes implementation work; unresolved product and hosting choices are listed separately.

## 1. Executive summary

Add a modular NestJS monolith with PostgreSQL and TypeORM, exposed through same-origin `/api/v1` HTTPS routes. Keep IndexedDB as the application's working store. Calendar and log edits must complete locally without a network connection or account. Authentication enables account ownership and synchronization; it must not gate the calendar behind an online login.

Synchronize the three entities already exchanged by PeerJS: period days, cycle settings, and daily log entries. Keep profile language/theme device-local and predictions derived locally. Preserve the current date-based and singleton identifiers; use cryptographically generated UUIDs for installations, mutations, imports, accounts, and sessions. A random UUID for each daily record would introduce a second identity for data already uniquely identified by its date.

Use an atomic IndexedDB outbox, revision-checked HTTPS pushes, and paginated pulls of the latest changed entity states. Serialize revision allocation per account in PostgreSQL so committed changes cannot be skipped. Detect concurrent edits explicitly, retain both candidates locally, and require review when content differs. Do not use client timestamps to select a winner.

First sign-in is a resumable merge, never a replacement of the local database. Inventory and back up actual application tables, compare them with server state, upload acknowledged batches, and preserve unaccepted records. A PeerJS acknowledgement is not evidence that a server has a record.

Choose opaque, database-backed browser sessions as the explicitly permitted alternative to access/refresh JWTs. Use an HttpOnly Secure cookie, server-enforced expiry and immediate revocation, plus CSRF protection. This keeps the API processes stateless while storing necessary session state in PostgreSQL. Transactional email for password reset is a production launch dependency.

Deprecate PeerJS for account-bound datasets. During transition, allow legacy P2P only in an unbound local workspace; stop it before migration or account sync. Do not let its timestamp-based ordering modify data governed by server revisions.

## 2. Current-state findings with repository references

### 2.1 Stack and conventions — confirmed

| Evidence | Finding |
| --- | --- |
| [package.json](/Users/karinaibragimova/Desktop/papka/tracker/package.json), [package-lock.json](/Users/karinaibragimova/Desktop/papka/tracker/package-lock.json) | Locked Angular core **22.0.2**, CLI **22.0.3**, TypeScript **6.0.3**, Dexie **4.4.2**, PeerJS **1.5.5**, Vitest **4.1.6**. Angular dependency ranges start at 22; do not infer Angular 20 from the README. |
| [tsconfig.json](/Users/karinaibragimova/Desktop/papka/tracker/tsconfig.json) | Strict TypeScript, strict templates/injection, ES2022, isolated modules. |
| [app.routes.ts](/Users/karinaibragimova/Desktop/papka/tracker/src/app/app.routes.ts) | Lazy standalone pages: onboarding, home, calendar, profile. Home/calendar/profile currently use `requireCycleSettingsGuard`, not authentication guards. |
| [AGENTS.md](/Users/karinaibragimova/Desktop/papka/tracker/AGENTS.md) | Signals/computed, OnPush, `inject()`, reactive forms, native template control flow, strict types, accessible UI, no `rm`/`rmdir`. New Angular services should follow its root-provider instruction. Existing services mix `@Service()` and `@Injectable({ providedIn: 'root' })`; do not mechanically rewrite them as part of backend work. |
| [log-entries.service.ts](/Users/karinaibragimova/Desktop/papka/tracker/src/app/core/services/log-entries.service.ts), [cycle-settings.service.ts](/Users/karinaibragimova/Desktop/papka/tracker/src/app/core/services/cycle-settings.service.ts) | Service-level signals and `toSignal(from(liveQuery(...)))`; no NgRx store. `LogEntriesService.saveEntry()` and `CycleSettingsService.saveCycleSettings()` delegate writes to sync storage. |
| [tracker-db.ts](/Users/karinaibragimova/Desktop/papka/tracker/src/app/core/db/tracker-db.ts) | A module-level exported Dexie `db`, typed with `EntityTable`. There is no complete repository abstraction: some components read `db` directly. |

### 2.2 Complete persisted-data inventory — confirmed

All ten IndexedDB stores are declared in [tracker-db.ts](/Users/karinaibragimova/Desktop/papka/tracker/src/app/core/db/tracker-db.ts). String timestamps are generated by the browser. There are no database-enforced foreign keys.

| Store / type | Key, complete fields, secondary indexes | Relationships, deletion and scope |
| --- | --- | --- |
| `periodDays` / `PeriodDayRecord` | PK `dateKey`; `year:number`, `month:number`, `createdAt:string`, `updatedAt:string`. Indexes `[year+month]`, `updatedAt`. | One marked period day per `YYYY-MM-DD`. `month` is **zero-based**, written with `Date.getMonth()` in `Calendar.addPeriodDay()`. Physically deleted by `recordLocalDelete`; sync tombstone retained. Synced. |
| `cycleSettings` / `CycleSettingsRecord` | PK `id:'default'`; `cycleLength:number`, `periodLength:number`, `updatedAt:string`; index `updatedAt`. | Singleton; saved values normalized to positive truncated integers. Computed fallback 28/5 is not a stored row. Generic sync code supports deletion, but no dedicated delete UI was found. Synced. |
| `logEntries` / `CycleLogRecord` | PK `dateKey`; `flowIntensity:'none'\|'light'\|'medium'\|'heavy'`; `symptoms:('cramps'\|'headache'\|'bloating'\|'acne'\|'tender'\|'fatigue')[]`; `mood:'happy'\|'calm'\|'sensitive'\|'low'\|'irritated'`; `sexualActivity:boolean`, `vaginalDischarge:boolean`, `notes:string`, `createdAt:string`, `updatedAt:string`; index `updatedAt`. | One log per date; shares a date with a possible period day but is **not dependent on its existence**. `saveEntry()` trims notes and preserves existing `createdAt`. Generic sync deletion supported; no delete method exposed by `LogEntriesService`. Synced. |
| `profileSettings` / `ProfileSettingsType` | PK `id:'default'`; `language:string`, `theme:'light'\|'dark'`, `updatedAt:string`; index `updatedAt`. | `ProfileSettings.saveProfileSettings()` writes directly. Device-local in actual transport despite appearing in protocol types. No normal delete UI. |
| `cyclePredictions` / `CyclePredictionType` | PK `id:'default'`; `nextPeriod:PredictionResult`, `ovulation:PredictionResult`, `updatedAt:string`; index `updatedAt`. | Derived from period history. `PredictionResult` has `likely:string\|null`, `window:{start,end}\|null`, `confidence:number`, `notes:string[]` per installed `cyclia/dist/index.d.ts`. `CyclePrediction.calculatePredictions()` deletes it when fewer than two starts exist. `fertile`/`summary` are computed temporarily but not persisted. Never synced. |
| `syncMetadata` / `SyncMetadataRecord` | PK `id:'sync'`; `deviceId`, `datasetVersion:number`, `lastSyncedAt:string\|null`, `protocolVersion:number`, `updatedAt`; index `updatedAt`. | Single installation/dataset metadata record. No user/account scope. |
| `syncEntities` / `SyncEntityRecord` | PK `entityKey` = `kind:entityId`; `kind`, `entityId`, `deviceId`, `entityVersion:number`, `datasetVersion:number`, `updatedAt`, `deletedAt:string\|null`, `payload:string` (JSON). Indexes `kind`, `entityId`, `updatedAt`, `datasetVersion`, `deletedAt`. | Latest sync shadow. A delete retains the previous payload or JSON null in this store. References app records by kind/key, not FK. |
| `syncChanges` / `SyncChangeRecord` | PK `changeId`; `kind`, `entityId`, `operation:'upsert'\|'delete'`, `deviceId`, `entityVersion`, `datasetVersion`, `createdAt`, `updatedAt`, JSON-string `payload`, `status:'pending'\|'sent'\|'acked'\|'failed'`, `attempts:number`, `lastAttemptAt:string\|null`, `acknowledgedAt:string\|null`. Indexes `kind`, `entityId`, `updatedAt`, `status`, `datasetVersion`. | Existing journal, including received changes. IDs combine device/kind/key/time, not UUIDs. Pending queries exclude profile. No account/transport-specific acknowledgement. No cleanup policy found. |
| `syncTombstones` / `SyncTombstoneRecord` | PK `tombstoneId` = `kind:entityId`; `kind`, `entityId`, `deviceId`, `entityVersion`, `deletedAt`, `updatedAt`. Indexes `kind`, `entityId`, `deletedAt`, `updatedAt`. | Removes app rows without forgetting deletion. Upserts remove matching tombstones. No expiry found. |
| `syncConflicts` / `SyncConflictRecord` | PK `conflictId`; `kind`, `entityId`, `localChangeId`, `remoteChangeId`, `localPayload`, `remotePayload` (serialized changes), `resolution:'unresolved'\|'local'\|'remote'`, `resolvedChangeId:string\|null`, `reason`, `resolvedAt`. Indexes `kind`, `entityId`, `resolution`, `resolvedAt`. | References changes by string; stores both candidates. `resolvedAt` also holds discovery time for unresolved conflicts, so its name is misleading. No retention/cleanup found. |

Additional persistence: `SyncStorageService.getOrCreateDeviceId()` stores `tracker-device-id` in localStorage, normally `device-<UUID>` with a timestamp/random fallback. The same identity is copied into sync metadata and used as a PeerJS ID. This is an installation identity, not authentication. Angular's production service worker separately caches application assets in browser Cache Storage. No stored credentials, account model, or other application localStorage/sessionStorage keys were found in the inspected source.

**Database-name and migration hazard:** `TRACKER_DB_NAME` says `tracker-db`, but the actual constructor is `new Dexie('TrackerApp')`. Preserve **TrackerApp** during upgrade. The file declares only version 4, with a version-4 upgrade callback filling missing conflict `resolution`, payloads, and `resolvedChangeId`. Historical version 1–3 declarations are not present in this checkout. Obtain old-release fixtures before claiming all historical upgrades work. Do not open a new empty database merely by starting to use the misleading constant.

### 2.3 PeerJS behavior — confirmed

Relevant classes: [PeerSyncService](/Users/karinaibragimova/Desktop/papka/tracker/src/app/core/sync/peer-sync.service.ts), [SyncConnectionService](/Users/karinaibragimova/Desktop/papka/tracker/src/app/core/sync/sync-connection.service.ts), [SyncStorageService](/Users/karinaibragimova/Desktop/papka/tracker/src/app/core/sync/sync-storage.service.ts), [sync-protocol.ts](/Users/karinaibragimova/Desktop/papka/tracker/src/app/core/sync/sync-protocol.ts).

1. **Discovery and connection:** `SyncPanelComponent` starts PeerJS when constructed on the profile page. The user shares/types a peer ID; the receiver explicitly accepts an incoming connection. There is no account device directory or automatic LAN discovery. `new Peer(id, options)` does not configure a custom signaling host. Environment config supplies Google and Cloudflare STUN only; no TURN configuration is shipped. JSON WebRTC data channels use `reliable:true`. Connection opening has a 15-second timeout. Simultaneous connections are resolved deterministically by peer-ID ordering.
2. **Negotiation:** protocol version 3, identity checks, session IDs and a coordinator chosen by lexicographically lower device ID. Messages include handshake, session request, snapshot request, snapshot, change, acknowledgement, completion, heartbeat and error. Although the handshake type has a `sessionToken`, no account-authentication validation is implemented.
3. **What is exchanged:** `CALENDAR_SYNC_KINDS` contains `periodDay`, `cycleSettings`, `logEntry`. Each session sends a full snapshot of active entities and tombstones, then pending upserts/deletes. `splitSnapshot()` targets 48 KiB chunks; chunks are buffered in memory and combined before application. This is not a strict final-envelope or oversized-record bound. `exportSnapshotMessages()` is a separate unchunked helper and does not implement its `maxBytes` argument.
4. **Change detection:** all ordinary calendar/settings/log writes go through `recordLocalUpsert()` / `recordLocalDelete()`. `pendingChanges` uses Dexie `liveQuery`; an Angular effect in `SyncConnectionService` sends pending work or starts another session when connected. There is no generic IndexedDB mutation hook. Profile and prediction writes deliberately bypass the journal.
5. **Versions:** local `entityVersion` increments per entity and `datasetVersion` increments per local mutation. Receiving data takes a maximum dataset version. These are not server revisions, vector clocks, or a safe global change cursor. `backfillExistingData()` seeds sync shadows only if datasetVersion is zero and no shadows exist; it does not create journal entries. An interrupted partial backfill can therefore leave rows without shadows.
6. **Duplicates and conflicts:** `applyRemoteChange()` skips a known `changeId`. With no local entity it applies the remote candidate; otherwise it applies only when there is no unacknowledged local change and `compareSyncChanges()` says remote is newer. That comparator uses browser `updatedAt`, then device ID, then change ID. Other cases become persistent manual-review conflicts, including older nonduplicate remote values. The exported `resolveSyncConflict()` helper implements timestamp last-write-wins and has tests, but the storage application path does **not** use it to automatically resolve conflicts. `resolveConflict()` creates a new local operation for the chosen candidate.
7. **Acknowledgement:** remote changes are recorded as acked even when stored as conflicts. An ACK therefore means receipt/processing, not necessarily that both views now agree. Snapshots and changes have separate acknowledgements; completion requires incoming snapshot application, outgoing acknowledgements, and exchanged completion messages. `lastSyncedAt` updates only on completion, while UI may still show `needs-review`.
8. **Retries and interruption:** unacknowledged changes and snapshots are retransmitted every 5 seconds while syncing; a 30-second no-progress timeout fails the session. Heartbeats run every 30 seconds. Signaling restarts use exponential delays capped at 30 seconds without jitter; this restarts signaling, not a durable server transfer. Connection-generation/session guards discard stale callbacks. Snapshot chunks and in-flight sets disappear on detach; persisted journal/shadows allow a later full session to retry.
9. **Deletion:** app rows are physically removed, but sync entity metadata and tombstones persist. Snapshots include tombstones. There is no garbage collection or peer-specific acknowledgement watermark.
10. **Atomicity gaps:** writes to app tables, journal, shadows, tombstones and metadata are separate awaits, without a surrounding Dexie transaction. A promise queue serializes local writes within one service instance, not across tabs or against all remote writes. `applySnapshot()` applies records sequentially, not atomically. `markChangeFailed()` replaces the record payload with an error object; do not reuse that failure representation for a retryable server outbox.

**Reusable:** domain types/enums, mutation entry points, Dexie reactivity, local conflict candidate display, typed protocol-validation concepts, acknowledged-completion UX, and mocked transport test patterns. **Replace or isolate:** peer-global ack status, timestamp ordering, current change IDs, nontransactional writes, incomplete backfill assumptions, peer session/cursor semantics, and the destructive error-payload behavior.

### 2.4 Offline and UI behavior — confirmed

- [Calendar](/Users/karinaibragimova/Desktop/papka/tracker/src/app/pages/calendar-page/components/calendar/calendar.ts) and [HomePage](/Users/karinaibragimova/Desktop/papka/tracker/src/app/pages/home/home-page.ts) query period days directly with `liveQuery`. Log entries and settings expose equivalent reactive signals through services. Committed local/remote IndexedDB writes refresh these views without a backend fetch.
- [CyclePrediction.calculatePredictions()](/Users/karinaibragimova/Desktop/papka/tracker/src/app/core/services/cycle-prediction.ts) is called after calendar toggles. No general remote-write prediction invalidation was found; server pulls must add this rather than synchronize prediction caches.
- [SyncStateService](/Users/karinaibragimova/Desktop/papka/tracker/src/app/core/sync/sync-state.service.ts) combines P2P status/counts/conflicts. [SyncPanelComponent](/Users/karinaibragimova/Desktop/papka/tracker/src/app/shared/components/sync-panel/sync-panel.component.ts) already renders conflict summaries and focuses the conflict list.
- [app.config.ts](/Users/karinaibragimova/Desktop/papka/tracker/src/app/app.config.ts) initializes theme/language from IndexedDB and registers the worker outside development. [ngsw-config.json](/Users/karinaibragimova/Desktop/papka/tracker/ngsw-config.json) prefetches JS/CSS/shell and lazily caches image/font assets; it has no API data group. Translation JSON is not explicitly included in its asset patterns, so cold offline language availability must be tested and corrected during integration.
- [AppUpdateService](/Users/karinaibragimova/Desktop/papka/tracker/src/app/core/services/app-update.service.ts) checks after stability, shows an update notice and activates/reloads on user action. No background server sync, authenticated startup restoration, or actual-request connectivity model exists.

### 2.5 Build, deployment, tests and evidence limits — confirmed

- npm lockfile and scripts for start/build/watch/Vitest exist; [angular.json](/Users/karinaibragimova/Desktop/papka/tracker/angular.json) uses `@angular/build:application`, production hashing/service worker, 500 kB/1 MB initial warning/error budgets and 4/8 kB component-style budgets. Angular source stays under `src`; its tsconfig excludes spec files.
- [vitest.config.ts](/Users/karinaibragimova/Desktop/papka/tracker/vitest.config.ts) uses Analog Angular integration, jsdom, `src/setup-tests.ts` and `src/**/*.spec.ts`. Sync specs mock storage/PeerJS; storage tests now await signal emission with `vi.waitFor`. There is no lint script/config in the inspected project. Prettier rules live in package.json; EditorConfig uses two spaces.
- [public/_redirects](/Users/karinaibragimova/Desktop/papka/tracker/public/_redirects) has an SPA fallback. This suggests static hosting, but does not prove a provider. No backend, Docker setup, CI workflow, secret configuration, transactional email integration, API URL or authentication implementation was found. [environment.ts](/Users/karinaibragimova/Desktop/papka/tracker/src/environments/environment.ts) currently contains only ICE servers; no Angular environment replacements are configured.
- [README.md](/Users/karinaibragimova/Desktop/papka/tracker/README.md) still describes Angular CLI 20/Karma and is stale. [docs/plans/fix-sync-reliability.md](/Users/karinaibragimova/Desktop/papka/tracker/docs/plans/fix-sync-reliability.md) says onboarding was removed, but the current routes and components contain onboarding and cycle-settings forms. Treat current source as evidence; settle intended onboarding behavior separately.
- AGENTS.md records historical IndexedDB/jsdom failures, stale component tests and a Node 24.17.0 production-build exit 134. These are **reported previous failures**, not results of this analysis. No application tests were run for this documentation-only task.

## 3. Assumptions and open questions

| Decision | Proposed default / consequence | Resolve by |
| --- | --- | --- |
| Hosting, regional reachability, data residency | Same-origin static app plus `/api` reverse proxy to one NestJS deployment and managed PostgreSQL. Test DNS/TLS/HTTPS and email from target networks, including Russia; HTTPS removes WebRTC dependence but cannot guarantee an unblocked host. | Before infrastructure selection. |
| Transactional email | None found. Add a provider/SMTP adapter for reset delivery before production accounts launch. Verification starts as a marked follow-up during development and ships alongside email readiness if practical. No production reset tokens in console logs. | Auth phase. |
| Onboarding intent | Preserve current guard behavior until confirmed. New-device bootstrap should finish locally before evaluating whether setup is needed; retain an offline setup option. | Frontend design. |
| Profile portability | Keep language/theme per installation, matching actual P2P filtering. A later preference-sync feature needs its own conflict policy. | Product sign-off, nonblocking with this default. |
| Multiple accounts on one browser | V1 supports one bound dataset per browser. Signing into another account cannot silently reassign or upload it. Require export and an explicit local-workspace switch/reset flow before another account can sync. | Before import UX. |
| Medical field limits | Preserve existing positive-integer semantics; proposed technical upper bound 32-bit positive integer for lengths and 16 KiB UTF-8 notes, not clinical limits. Quarantine oversized/invalid legacy rows rather than truncate. | Before DTOs and fixtures. |
| Historical installed schemas | Only v4 declaration is present. Recover v1–3 schemas from release history and obtain anonymized fixtures; do not assume the declared upgrade callback covers everything. | Migration phase, release gate. |
| Recovery/export | No downloadable backup flow found; implement versioned local export and validated restore/merge preview before destructive cleanup. Browser storage is not a backup. | Before first merge release. |
| Retention/capacity | Keep compact tombstones and mutation receipts for account lifetime in v1; no automatic tombstone purge. Old content must not remain in server tombstones. Define backup/log retention and account quotas with the operator. | Before production. |
| Session usability | Start with 30-minute idle lease, 30-day absolute lifetime, renewable while valid. Long offline gaps may require sign-in before sync, while offline CRUD continues. Product can adjust idle duration after security/usability review. | Auth phase. |

All numerical API limits and session/retention defaults below are proposed policy, not inferred repository behavior. No external identity provider is present. Do not introduce unrelated infrastructure to answer these questions.

## 4. Recommended architecture and database decision

### 4.1 Small deployment

Angular UI → IndexedDB/domain services + durable local outbox → HTTPS coordinator → NestJS `/api/v1` → PostgreSQL. Keep backend code in a new `backend/` package with its own tsconfig/package/lockfile; avoid converting the existing Angular repository into an Nx workspace or reorganizing `src`. Generate a small typed client contract into Angular from backend OpenAPI, without importing TypeORM entities or Nest decorators into the browser.

One deployment, one database, no Redis, queues, WebSockets, event bus, microservices or admin UI. An optional PostgreSQL Docker Compose service helps local development/integration tests; Angular and Nest can run as normal processes. API processes carry no durable in-memory user state; PostgreSQL holds sessions, rate-limit buckets, receipts and sync revisions.

### 4.2 PostgreSQL versus MongoDB for these records

| Requirement | PostgreSQL | MongoDB | Decision impact |
| --- | --- | --- | --- |
| Daily records and singleton settings | Composite primary/unique keys directly enforce one record per user/date and one settings row per user. | Compound unique indexes can enforce the same logical uniqueness. | Both viable; SQL maps naturally to the existing keys. |
| Ownership/session relations | Foreign keys and account-scoped composites enforce references and deletion. | References and ownership consistency mostly need application enforcement. | Relational constraints help avoid cross-account linkage. |
| Atomic mutation + receipt + revision | Ordinary transaction and row lock on account counter. | Multi-document transactions supported, with replica-set/sharded deployment requirements. | No basis to claim MongoDB lacks transactions; SQL is simpler for this particular write boundary. |
| Domain payloads | Typed columns/enums, arrays for symptoms; JSONB only for constrained auxiliary metadata. | BSON documents accommodate nested fields and arrays. | Three small stable schemas do not justify a document database. Predictions remain local. |
| Conflict/cursor semantics | Revision predicates and deterministic indexed queries; application still defines merge policy. | Can implement the same checks/counter and indexed queries, but still needs custom protocol. | Neither database automatically solves offline conflicts. |
| Migrations | Reviewed SQL/schema migrations and database constraints. | Schema flexibility still requires versioned validators, indexes and data migrations. | Explicit schema is useful for older client compatibility. |
| Hosting, backup, maintenance | One managed database, automated snapshots/PITR and restore drills; local single PostgreSQL container. | Managed MongoDB backup options also work; transaction-capable local setup adds replica-set configuration. | No repo-specific MongoDB advantage found. Verify costs/availability with chosen provider. |

**Recommendation: PostgreSQL.** Constraints are suited to this ownership model; see [PostgreSQL constraints](https://www.postgresql.org/docs/18/ddl-constraints.html). MongoDB's transactional capabilities are real, but add no needed benefit here; see [MongoDB transactions](https://www.mongodb.com/docs/manual/core/transactions/). The deployment/maintenance preference is an architectural judgment, not a benchmark claim.

**Select TypeORM with PostgreSQL's `pg` driver.** It fits Nest modules and permits explicit account-row locks, composite keys and transaction-manager-scoped queries. Prisma would also be reasonable, but there is no existing ORM to preserve, and explicit SQL transaction control is central to this protocol. Keep persistence behind repositories and use the transaction's entity manager for every write in a batch; never mix global repositories into that transaction. Reviewed migrations only, `synchronize:false` in all persistent environments. Pin compatible Nest/TypeORM/Node versions during setup rather than assume frontend compiler versions work unchanged on the backend. References: [Nest database integration](https://docs.nestjs.com/techniques/database), [TypeORM transactions](https://typeorm.io/docs/transactions/).

## 5. Authentication and authorization design

### 5.1 Essential flows

- Registration: validate email/password, normalize email with a documented lowercase/trim policy without provider-specific dot/plus rewriting. Insert once under a unique normalized email constraint. Return the same `202` response for new/existing addresses, without creating a logged-in session as a distinguishable registration side effect. UI then offers sign-in. Never overwrite an existing account/password through registration.
- Sign-in: verify password, return generic `INVALID_CREDENTIALS` for absent email, wrong password or disabled account. Use a dummy password hash check for nonexistent users. Successful sign-in creates a new session, returns current user/session metadata and asks the user to review the first local merge.
- Passwords: Argon2id with random library-generated salts; initial setting `m=19456 KiB, t=2, p=1` or stronger after deployment benchmarking. Store the encoded algorithm/parameters/hash. Allow password managers/paste, 15–128 characters with a bounded UTF-8 byte length; no silent trim/truncation or arbitrary composition rules. Rehash on successful login when cost policy increases. These proposed parameters meet the referenced minimum; benchmark concurrent memory use. [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).
- Password reset: request always returns `202` with generic wording and similar processing timing. Generate a 256-bit random token, store its SHA-256 verifier, 30-minute expiry and single-use state. Send only through the mail adapter. Consumption locks the token and user, changes the password and revokes all sessions atomically. Do not automatically sign in after reset. Reissue invalidates previous unused reset tokens. Invalid, used and expired tokens share one error. Reset links use a configured trusted public URL, never the request Host header. [OWASP password reset](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html).
- Email verification: no email capability is confirmed. Mark verification as **follow-up dependent on mail provisioning**, with `emailVerifiedAt:null` initially. Once mail is available, add a distinct single-use 24-hour verification token and resend flow; never reuse reset tokens. Reset delivery is still mandatory for production even if verification is delayed. Do not retroactively block offline CRUD if verification later becomes a sync requirement.
- Current user, session list and individual/current-session revocation are first-release functionality. Account deletion requires password reauthentication, an explicit warning about unuploaded data and an export opportunity.

### 5.2 Browser session and CSRF contract

Use the allowed **server-session alternative**, not a homemade JWT refresh scheme. The credential is a high-entropy opaque verifier, and every authenticated request checks its database record for ownership, expiry and revocation. Its short authorization lease is the server's 30-minute idle expiry, bounded by an absolute 30-day expiry; a cookie's Max-Age alone is not authorization. `POST /auth/session/renew` extends only a still-valid lease, never the absolute expiry or a revoked/expired session. No separate access/refresh token pair is stored in JavaScript. A new sign-in issues a new session ID/secret; password reset revokes all sessions. Routine lease renewal need not change the verifier, avoiding refresh-token rotation races; any future JWT alternative must implement rotation/reuse detection separately. [OWASP session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).

Proposed cookie: `__Host-tracker-session=<sessionId>.<randomVerifier>; HttpOnly; Secure; SameSite=Lax; Path=/`, no Domain. Store only verifier hashes server-side. `SameSite=Lax` supports email links but does not replace CSRF checks. The browser retains a credential only in this protected cookie; localStorage/IndexedDB may hold nonsecret account-binding/display metadata, never passwords/session verifiers.

Use a session-bound synchronizer CSRF token kept in Angular memory and obtained from `/auth/csrf`; pre-authentication uses a short-lived pre-auth session with no user. Store a hash of the CSRF token and replace the pre-auth session on sign-in to prevent fixation. Unsafe methods require `X-CSRF-Token`, expected Origin, JSON content type and appropriate Fetch Metadata checks. Include sign-in, registration, reset consumption, renewal, logout and account deletion. CSRF tokens are not authentication credentials. Fetch a new token after reload/session replacement. Reject unsolicited cross-origin unsafe requests. [OWASP CSRF guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).

Default same-origin proxy means no production CORS requirement. If a separate origin is unavoidable, allow only the exact HTTPS app origin with credentials, narrow methods/headers and `Vary: Origin`; never `*` with credentials. Keep both origins same-site if possible; do not silently switch to third-party `SameSite=None` cookies. The Angular API interceptor attaches the CSRF header only to the configured API origin/path and sets credentials only where needed. Angular's built-in XSRF support is not a substitute for server validation; an in-memory synchronizer token requires a matching interceptor. [Angular security](https://angular.dev/best-practices/security).

Online logout revokes the session and clears the cookie with identical attributes. Offline logout clears the local authenticated view, pauses sync, retains account binding/outbox, and records a pending logout action; it cannot revoke a server session or delete an HttpOnly cookie without a response. UI must say server sign-out is pending. On reconnection, obtain CSRF if needed and submit logout **before** session restoration/sync; a 401 is already signed out. Offer local-data removal separately, after export, never automatically on logout. Browser offline access is not an OS-level privacy lock.

### 5.3 Server ownership and abuse controls

All repositories accept the authenticated principal's `userId`; no sync DTO accepts ownership fields. Reads, pushes, receipts, imports and session revocations are constrained by that user in every query. An installation ID is untrusted routing metadata, not proof of identity; it must match the current session's device registration. Missing and other-user resource IDs both return 404. Never expose another user's row while reporting a uniqueness or conflict error.

Initial distributed rate limits: registration 5/hour/IP; sign-in 10/15 min per HMAC-normalized-email bucket plus 50/15 min/IP; reset request 3/hour/email and 10/hour/IP; reset consume 10/15 min/IP; verification resend 3/hour/user; authenticated sync a modest configurable per-user budget (initially 60 requests/minute). Use PostgreSQL atomic expiring counters plus reverse-proxy coarse limits, not process-local counters across replicas. Honor `Retry-After`; do not permanently lock accounts based solely on attacker-triggered failures. Keep messages generic, including registration/reset duplicates.

Later Google/Apple sign-in can add `externalIdentities(userId, provider, subject)` with unique `(provider,subject)`. Link only with verified provider claims and explicit authenticated account linking. All data continues to reference the existing internal user ID.

## 6. Data model

### 6.1 Identity and time conventions

Keep `entityId=YYYY-MM-DD` for `periodDay` and `logEntry`, and `entityId=default` for `cycleSettings`. These are stable, client-generated logical IDs available offline. The actual server identity is `(authenticatedUserId, kind, entityId)`. Two users can legitimately have identical dates. This deliberate exception to UUID entity IDs avoids duplicate daily rows and rewriting existing keys/relationships. Generate UUID v4 with `crypto.randomUUID()` for every new mutation, installation, import and import item; use server CSPRNG UUIDs for users/sessions. Do not use the existing timestamp change-ID formula for HTTPS.

`dateKey` is a calendar date, not a UTC timestamp; store it as SQL `date` and serialize unchanged. Validate real dates, including leap years. A date change is a new record plus explicit deletion of the old one, not a primary-key rename. Store server times as `timestamptz`. Preserve client-created/updated timestamps separately as provenance/display information; they do not order conflicts. Sync revision is a PostgreSQL bigint, serialized as a decimal **string** in JSON and IndexedDB to avoid JavaScript integer overflow.

### 6.2 Proposed PostgreSQL schema (no migration code)

All non-optional fields below are NOT NULL. All user-owned records have an indexed FK to `users.id` with account-deletion cascade, except short-lived pre-auth sessions which have no user. Repository methods enforce the same scope. Enum/check constraints validate allowed kinds, operation/status values and nonnegative counters. Do not allow ORM entity mass assignment from request bodies.

| Table | Fields | Keys / indexes / constraints |
| --- | --- | --- |
| `users` | `id uuid`, `email text`, `normalized_email text`, `password_hash text`, `email_verified_at timestamptz?`, `created_at`, `updated_at`, `disabled_at timestamptz?` | PK id; unique normalized_email. Email max 254 characters; password hash never serialized. |
| `devices` | `user_id uuid`, `installation_id uuid`, `label varchar(80)`, `created_at`, `last_seen_at`, `revoked_at?` | PK `(user_id,installation_id)`; index `(user_id,last_seen_at)`. Different users may use the same installation ID; that grants no access. V1 exposes sessions, not a separate public device-management API. |
| `sessions` | `id uuid`, `user_id uuid?`, `installation_id uuid?`, `verifier_hash bytea`, `csrf_nonce bytea`, `csrf_token_hash bytea`, `created_at`, `last_seen_at`, `idle_expires_at`, `absolute_expires_at`, `revoked_at?`, `device_label varchar(80)` | PK id; index `(user_id,revoked_at)`, expiry indexes; composite device FK when authenticated. Pre-auth sessions expire after 10 minutes. CSRF token is deterministically derived with server HMAC key + session ID + random nonce, allowing repeated `/csrf` calls without invalidating other tabs, and verified against stored hash. |
| `account_tokens` | `id uuid`, `user_id uuid`, `purpose reset\|verify_email`, `token_hash bytea`, `created_at`, `expires_at`, `consumed_at?` | PK id; unique token_hash; index `(user_id,purpose)`, expiry. Token consumption/user update/session revocation in one transaction. |
| `account_sync_state` | `user_id uuid`, `epoch uuid`, `current_revision bigint` default 0, `updated_at` | PK user_id. Row is the per-account serialization lock. Epoch changes only for controlled history reset/disaster recovery, not every login. |
| `period_days` | `user_id uuid`, `date_key date`, `revision bigint`, `server_created_at`, `server_updated_at`, `deleted_at?`, `last_device_id uuid`, `client_created_at timestamptz?`, `client_updated_at timestamptz?` | PK `(user_id,date_key)`; index `(user_id,revision)`. Year/month are derived from date; adapter returns legacy year and zero-based month locally. No duplicated independent year/month columns to drift. |
| `log_entries` | Same identity/revision/server/client metadata as period_days; `flow_intensity text?`, `symptoms text[]?`, `mood text?`, `sexual_activity boolean?`, `vaginal_discharge boolean?`, `notes text?` | PK `(user_id,date_key)`; index `(user_id,revision)`. For active rows require all domain fields, enum checks, unique symptom members and allowed set, notes ≤16 KiB UTF-8. For tombstones domain fields are null. No FK to period_days. |
| `cycle_settings` | `user_id uuid`, `entity_id text` fixed `default`, `cycle_length integer?`, `period_length integer?`, `revision bigint`, `server_created_at`, `server_updated_at`, `deleted_at?`, `last_device_id uuid`, `client_updated_at timestamptz?` | PK user_id, check entity_id=`default`; index `(user_id,revision)`. Active values are positive integers; tombstone values null. No invented periodLength≤cycleLength clinical constraint. |
| `mutation_receipts` | `user_id uuid`, `mutation_id uuid`, `installation_id uuid`, `request_hash bytea`, `kind`, `entity_id text`, `operation`, `outcome applied\|noop\|conflict\|rejected`, `result_revision bigint?`, `error_code text?`, `invalid_fields text[]?`, `import_id uuid?`, `import_item_id uuid?`, `resolves_mutation_id uuid?`, `disposition accepted\|excluded\|null`, `resolved_by_mutation_id uuid?`, `disposition_reason text?`, `disposed_at timestamptz?`, `created_at` | PK `(user_id,mutation_id)`; index `(user_id,installation_id,created_at)`; unique `(user_id,import_id,import_item_id)` when import item is present. Composite FKs to device/import and account-scoped self-FKs for resolution links. One accepted disposition per original item. Store no notes, candidate bodies or raw passwords/tokens. Retain compact receipt for account lifetime. |
| `imports` | `user_id uuid`, `id uuid`, `installation_id uuid`, `manifest_hash bytea`, `source_schema_version integer`, `expected_item_count integer`, `processed_item_count integer`, `accepted_item_count integer`, `conflict_item_count integer`, `rejected_item_count integer`, `excluded_item_count integer`, `status pending\|running\|needs_review\|completed`, `created_at`, `updated_at`, `completed_at?` | PK `(user_id,id)`; index `(user_id,installation_id,status)`; counts reflect unique manifest items and their current dispositions, never delivery attempts. Unique immutable manifest per import ID; payload is local, not duplicated in this table. |
| `rate_limit_buckets` | `scope text`, `key_hash bytea`, `window_start timestamptz`, `count integer`, `expires_at` | PK `(scope,key_hash,window_start)`; expiry index; atomic increment. HMAC email/IP with a separate rotating abuse key; do not store raw identifiers in bucket keys. |

Composite `(user_id,last_device_id)` references devices on the three domain tables; session revocation must not delete device rows still referenced by data. Account deletion removes the whole account tree. Server-created timestamps on tombstone rows remain useful for lifecycle auditing, not conflict ordering. Wipe client provenance fields on deletion if they are unnecessary to the deletion response.

Do not persist `cyclePredictions`, language/theme, PeerJS protocol metadata or legacy P2P conflict history on the server. Do not add a generic domain JSON blob table when typed tables suffice. JSONB is available for a later bounded error-metadata extension; v1 needs only structured columns/arrays. The pull query uses a normalized UNION of the three domain tables, ordered by revision.

### 6.3 Proposed IndexedDB additions

Add an additive next version (expected v5 if no intervening release) to **TrackerApp**. Keep old app table keys and P2P stores. New tables avoid interpreting legacy `acked` as server acceptance:

| Store | Minimum fields and indexes |
| --- | --- |
| `accountBinding` | Singleton key; `userId\|null`, `installationId uuid`, `workspaceId uuid`, `transportMode local\|peer\|https`, `schemaVersion`, `pendingLogout:boolean`; no credential. |
| `serverSyncState` | PK userId; `epoch\|null`, `cursor:string`, `targetRevision:string\|null`, `lastSuccessfulSyncAt\|null`, `bootstrapState`, `leaseOwner?`, `leaseExpiresAt?`. |
| `serverEntities` | PK `[userId+kind+entityId]`; confirmed `revision`, `deletedAt`, canonical payload or null. This is the acknowledged server base, separate from optimistic app rows. Index revision. |
| `serverOutbox` | PK mutationId UUID; workspace/user scope, kind/key, operation, expectedRevision, immutable payload, optional predecessor mutation ID, localSequence, import/item IDs, status `draft\|pending\|sending\|acknowledged\|conflict\|rejected`, attempts, nextAttemptAt, lastErrorCode/field names, acknowledgedRevision. Index `[userId+status]`, `[kind+entityId]`, localSequence. |
| `serverConflicts` | UUID key, user/workspace scope, mutationId, kind/key, original base revision/payload, local candidate, server candidate/revision/deleted state, status, createdAt, nullable resolvedAt and resolutionMutationId. Index `[userId+status]`. |
| `localImports` | UUID key, workspace/user scope, frozen manifest hash/count, state/progress, source version, exportedBackupAt?, completedAt?. |
| `localImportItems` | PK `[importId+itemId]`; kind/key, immutable candidate/delete, validation result, deterministic persisted mutationId, status, acknowledgedRevision. Index `[importId+status]`. |

Store original recovery candidates until acknowledged or explicitly resolved; use separate error fields, never overwrite payload with an error. Use one Dexie transaction for app mutation + base lookup + outbox insertion + local sequence change. No HTTP calls inside Dexie transactions. A local-only user still needs durable journaling/recovery, but there is no network attempt until they opt into account sync.

## 7. Synchronization protocol and conflict rules

### 7.1 Latest-state deltas and commit-safe cursors

V1 syncs **current state**, not an audit trail of every edit. Each entity row retains its latest server revision, including when deleted. A pull returns rows with `revision > after AND revision <= through`, across all three tables. Intermediate revisions superseded on the same row may be coalesced. This suits a small tracker and avoids an unbounded duplicate content event log. The local outbox still records each unacknowledged mutation.

On every mutating batch, lock `account_sync_state` for the authenticated user until transaction commit. Allocate the next revision by incrementing that row for each accepted state change, and update the domain row and receipt in the same transaction. Noop/conflict/rejected items do not advance it. Every write path, including restore/import, must use this coordinator. Do **not** use a free-running sequence as a commit-order guarantee: transactions could commit out of sequence. PostgreSQL row locks support the chosen serialization boundary. [PostgreSQL locking](https://www.postgresql.org/docs/current/explicit-locking.html).

The initial pull page captures `through=current_revision`. Each page executes a consistent read transaction; continuation carries signed/validated account-bound `{epoch,after,through}`. Return at most 200 items and 512 KiB, with a stable ordering by unique revision. `nextCursor` is the last returned revision while there are more eligible rows; on the final page it advances to `through`, including an empty page. Never use offset pagination or the number of rows as a cursor. Validate future revisions, epoch, account binding and token integrity.

**Concurrent pagination semantics:** if a row moves from revision 40 to 105 while a client is paging through 100, it may disappear from that bounded page range. It is fetched in the next round (`>100`). This is deliberate eventual convergence, not a frozen historical snapshot. A deletion must also receive revision 105 and remain as a tombstone, so it cannot disappear permanently. After finishing a range, start another round if the reported server head is newer; do not report synchronized until a final head check finds no remaining work. Bound runs to avoid starvation during continuous edits and resume soon. This rule must have a dedicated concurrency test.

### 7.2 Push lifecycle and idempotency

1. After checking session/device/epoch, structurally validate the entire envelope before writes. Limit 100 mutations and 256 KiB decompressed UTF-8 JSON; a single mutation must fit 24 KiB including metadata. Client batches by both count and bytes.
2. For each mutation, require UUID mutation ID, permitted kind/key/operation and a canonical request hash. Hash includes epoch, kind/key, payload, operation, expected revision, import/item identity, resolution linkage and installation identity, excluding batch request ID. Reject unknown fields such as userId.
3. Lock account counter; look up `(userId,mutationId)`. Existing identical hash returns its stored outcome with no new domain write, count increment or revision. Same ID/different content returns `IDEMPOTENCY_KEY_REUSED`. Idempotency applies to conflicts and permanent rejections too. A corrected mutation needs a new ID.
4. Evaluate operation against current row and expected revision. Creates require `expectedRevision:null` and no existing row/tombstone. Updates/deletes/restores require a nonnull exact base revision. See conflict rules below.
5. One PostgreSQL transaction commits **all accepted independent mutations plus all terminal per-item outcomes/receipts and import counters** in the batch. A semantically invalid item is recorded as rejected without preventing unrelated valid items. A transaction/connection failure rolls the entire batch back; structural 400/413 errors write nothing. V1 allows at most one mutation per `(kind,entityId)` in a batch, simplifying dependencies. This is a documented partial-success API, not arbitrary partial transaction commit.
6. Return results only after commit. Lost responses are retried with identical mutation IDs/bodies. The batch/request ID is for correlation only; mutation IDs provide correctness even if retries use different batch boundaries. Bound the full push response to 3 MiB, sufficient for 100 bounded current-record conflict snapshots plus outcome metadata; the smaller 512 KiB limit applies to paginated pulls. Never silently omit a terminal per-item result to fit an output limit.
7. Client transaction records acknowledgements, accepted revisions and import progress. Do not overwrite newer optimistic local edits on acknowledgement. Pull canonical values separately. When a receipt was created long ago, its accepted revision may be older than the current row; this is safe because ACK does not move the global pull cursor or replace current content.

Idempotency receipts have no automatic TTL in v1. Future receipt GC requires a separate device-epoch/sequence watermark protocol; do not evict receipts merely because a device has been offline for 90 days.

### 7.3 Local changes during sync and pull application

- Persist each local edit immediately. Coalesce only unsent drafts if useful; once submitted, a mutation's body and ID are immutable. Send at most one outstanding mutation per entity. Later edits become a dependent draft carrying the predecessor ID and preserved user intent.
- After predecessor acceptance, materialize its successor against the predecessor's accepted revision. If another device has since advanced the row, the server detects the conflict. Do not silently rebase the successor onto an unrelated latest revision and overwrite that edit. A rejected/conflicting predecessor blocks its dependent chain for review.
- Pull application is one Dexie transaction per page: update server shadows, apply clean entities to app tables, retain optimistic local rows/candidates where there is pending work, record conflicts when appropriate, and persist the next cursor last within the same transaction. Skip older/equal shadow revisions. A crash commits both data and cursor or neither.
- A pull does not acknowledge local mutations solely because payloads happen to match. Preserve IDs and obtain their receipts through push retry. An incoming canonical state that matches a confirmed predecessor can update its base without deleting subsequent drafts.
- Recompute derived predictions after committed period-day changes; schedule/coalesce calculations outside the sync data transaction. Do not send a derived cache back as a mutation.

### 7.4 Entity conflict policy

V1 deliberately favors **explicit whole-record conflict detection** over speculative field merging. It avoids silently losing sensitive log content and does not require trusting a client-supplied merge base. Disjoint edits can cause a review; field-aware merge can be added later with tests and server-verifiable bases.

| Entity / race | Policy |
| --- | --- |
| `periodDay`: independent create on same date | If both mean the same active period marker, return noop at the existing revision. Timestamps/year/month differences do not create another day. |
| `periodDay`: deletion versus new mark/restoration | Exact revision required. A stale create/update cannot revive a tombstone. Show explicit keep-deleted/restore choice. Restore is a separate operation against the current tombstone revision. |
| `logEntry`: concurrent creates on same date | Same normalized domain payload is a noop; differing payload is `LOGICAL_RECORD_CONFLICT`. Never invent a second daily log or concatenate notes without user choice. |
| `logEntry`: concurrent updates | If desired domain value already equals current value, noop is safe. Otherwise mismatch is `REVISION_CONFLICT`, even for different fields in v1. Show base, local and server values; user chooses/edits a merged log and submits a new mutation against current revision. Notes and symptom removals are never silently overwritten or unioned. |
| `cycleSettings`: create/update | Same two lengths are a noop. Otherwise revision mismatch is a conflict; review the pair together. Missing settings use computed local defaults but do not generate a server row merely by being read. |
| Any delete/update race | A delete requires the row revision seen by its author; if an update won first, delete conflicts. If delete won first, stale update conflicts. Deleting an already deleted row is a noop. Normal update never resurrects. |
| `profileSettings` / predictions | Not accepted in v1 sync. Return `UNSUPPORTED_ENTITY`; no server LWW policy. |

For two devices editing base revision 8, one update can commit as revision 9. The other cannot replace it under expected revision 8. Preserve its candidate and produce a conflict. This is optimistic concurrency, not “last write wins”: the first accepted update becomes current, and the competing edit remains unresolved. Resolution is itself concurrency checked; a third edit may require a new review.

Canonical equality excludes client timestamps and metadata. Validate payloads before comparing; sort/deduplicate symptoms for semantic comparison without accepting unknown values. Same-content noops are the only automatic convergence rule beyond exact-version updates. Accepting the server candidate resolves the local conflict after the user reviews the current shadow; keeping local or manually merging sends a new mutation. If current revision changed since review, refresh/reconfirm.

### 7.5 Deletion, retention and bootstrap

Deletion clears server log/settings payload and keeps only identity, revision, deletion time and essential attribution. Keep compact tombstones for account lifetime in v1; never remove them on age alone, and do not resurrect them on replay. Old content is not kept in a server event log or mutation receipt. Local unresolved conflict/backup copies have independent, user-visible retention.

Cleanup jobs remove expired pre-auth sessions, reset/verification tokens, rate buckets and expired/revoked sessions after a proposed 30-day security-event window. They may prune acknowledged local outbox payloads after a successful pull and a 30-day recovery window, excluding unresolved import/conflict records. Tombstone/receipt purge is **deferred**. If introduced, require at least a documented 90-day sync horizon, account epoch change, stale-cursor rejection and a complete baseline reconciliation that preserves outbox/candidates. Incremental pull over a purged deletion history is unsafe.

New device: create installation UUID, sign in, create local account binding, start pull at cursor 0 and apply all paginated current states/tombstones, then drain newer revisions and any local import work. Empty account returns cursor 0. No materialized snapshot endpoint is needed with compact tombstones retained. A new device with user-created local data follows section 8 rather than blindly applying this bootstrap over it.

Epoch mismatch returns `409 SYNC_EPOCH_CHANGED`; freeze pushes, export local state, clear only server shadows/cursor in a controlled rebase and perform a full current-state pull. Preserve app content, pending operations and deletion intent for reconciliation. Do not discard unseen local work or auto-relabel old mutation IDs into the new epoch. This procedure also handles restore from a database backup; rotate the epoch after restore so an old client cannot skip restored revisions.

### 7.6 Triggers, retries and mutual exclusion

Trigger sync after local transaction commit (debounced about 500 ms), successful sign-in/merge confirmation, app startup, window focus/visibility, a browser online hint, manual retry, and every 60 seconds while the app is visible and authenticated. This gives another device eventual updates without WebSockets. Background browser execution is best effort, not promised delivery while the app is closed.

Use a single-flight coordinator and a rerun flag per tab; coordinate tabs with Web Locks where available and an IndexedDB lease fallback, renewed by its owner. Recheck the lease before applying responses; the server remains idempotent if a suspended tab overlaps another. Auth renewal and logout are also single-flight/broadcast between tabs. Abort network work and reject stale callbacks when account/session/binding generation changes.

Actual network outcomes drive connectivity: timeout/DNS/fetch failures mean unavailable; a received 401 means reachable but unauthenticated; 403 is not offline; 5xx means server failure. `navigator.onLine` is only a hint. Use 20-second request timeout and exponential full-jitter retries from 1 second to 60 seconds; honor longer `Retry-After`, persist attempt/backoff metadata and pause aggressive retries in hidden/offline states. Show failure after repeated attempts but retain work and allow manual retry. Treat CSRF expiry with one CSRF refetch/retry; never loop auth errors.

### 7.7 PeerJS transition

Leave the legacy implementation and its tests during transition, but make workspace transport choice exclusive and durable. Before import: disconnect PeerJS, stop retries/start-on-profile behavior, wait for storage writes, and set HTTPS mode atomically with account binding. An account-bound dataset cannot use legacy `applyRemoteChange()` even while signed out. A legacy device must upgrade, sign in and use the import flow; an explicit export file can be staged for merge. Do not bridge server changes back into legacy P2P automatically.

Anonymous workspaces may continue their legacy protocol unchanged until deprecation. HTTPS must never share its ack status or timestamp conflict policy. Later removal can delete PeerJS dependencies and UI only after export/migration coverage and a communicated release window; preserve old local data until recovery is verified.

## 8. Existing IndexedDB data import

### 8.1 First-sign-in workflow

1. Restore/login online, obtain `/auth/me`, and compare it with local account binding. Stop on account mismatch without reading another account's pull into the same working tables. Never infer ownership from a user-entered email or local marker alone.
2. Present “Merge this device's existing data with this account” with the account email, counts of period days/logs/settings, pending deletions and known conflicts. Offer continue locally, export backup, and merge. Explain that account data becomes available on other signed-in devices. No local data is cleared by choosing merge.
3. Suspend P2P and briefly gate writes while taking a consistent Dexie read snapshot of **actual app tables**, legacy shadows/journal/tombstones/conflicts and version metadata. Do not trust `backfillExistingData()` coverage. Persist a frozen manifest, item UUIDs, import UUID and mutation IDs in one local transaction before uploading. Backup export includes all stores, schema/version and checksum, but no credentials. Implement restore validation/preview alongside export.
4. Bind the workspace to the authenticated user, preserve original candidates in `localImportItems`, then permit local editing again. Record the local journal sequence captured by the manifest: older unsent local-only edits represented by that frozen final state are covered by the import and must not be independently replayed into the account. Retain them for recovery and retire them only when their manifest item's acceptance/disposition is committed. New edits beyond that checkpoint become dependent journal work after each imported item; they must not change the frozen import body or progress hash. Binding and checkpointing happen in the same transaction so a crash cannot route old anonymous edits to a newly signed-in account.
5. Pull server current states into **staging/serverEntities**, without overwriting pre-import app rows. Finish the pull range, compare logical keys, and build the merge preview. Use `expectedRevision:null` for absent creates; for existing differing records do not silently choose the server's revision and overwrite it. Require conflict review or let a base-null import return a logical conflict.
6. Register import metadata with the API and submit ≤100 items/256 KiB per batch through `/sync/push`, carrying `importId` and `importItemId`. Snapshot-only imports use actual final local records, not a blind replay of every historical P2P journal event. Review unresolved legacy conflict candidates explicitly; do not quietly choose one because the current app table happens to contain it.
7. For each committed response, atomically mark item receipts, accepted revision and manifest progress locally. Only `applied`/`noop` is accepted. A network response alone, an old peer ACK, upload start or HTTP 200 containing a rejected item is not acceptance. A conflict/rejection is durable attention-required state, not a successful import.
8. Retry unknown items with their original immutable IDs/bodies. If server committed a batch but the browser crashed, receipt replay reconstructs progress. `/imports/:id` supplies counts/status; item-level acknowledgement is reconstructed by replaying the saved items, not guessing from counts.
9. Drain accepted canonical server values and dependent edits, resolve conflicts/invalid rows, then call import completion. Server verifies all expected items have terminal outcomes; `completed` requires every item accepted or an explicit recorded user disposition. For v1, use accepted resolution mutations for conflicts and corrected replacement items as described below; do not silently mark rejected rows ignored.
10. Write local `completedAt` only when all items are reconciled/acknowledged and canonical pull is committed. Keep an import with attention-required items as `needs_review`. Backup and local candidates remain available. A completed marker never authorizes deleting the user's app data.

**Resolution bookkeeping:** an original rejected/conflicting receipt's outcome remains immutable. A resolution push uses a new mutation ID and `resolvesMutationId` referencing that user's original item; the server verifies the link and current revision, records the new receipt, and atomically updates the original import item's accepted-disposition linkage. Use the `resolved_by_mutation_id` account-scoped self-FK from section 6, permitting one accepted disposition per original item. Count a manifest item once, not once per resolution attempt. Correcting an invalid value preserves the original candidate in local recovery storage; a deliberate exclusion requires an explicit user decision and separate `excluded` disposition with a reason code, not deletion of the candidate. The import completion API accepts reviewed exclusions and stores them on receipts; those are reported as exclusions, never uploaded records.

### 8.2 Required migration cases

| Case | Required handling |
| --- | --- |
| New account, no server data | Create active rows with original date/default keys. Import known legacy deletions as compact tombstone fences for absent keys so another old device cannot revive them silently. Server allocates revisions; no local timestamp becomes a revision. |
| Existing account plus additional local data | Union by kind/logical key. Import missing dates, noop identical active values, preserve differing logs/settings for review. Pull existing remote dates into app tables only after their local candidates have been durably staged. |
| Interruption after some batches | Resume same manifest/import/items/mutation IDs. Committed receipts deduplicate; rolled-back batches execute normally. Do not mark an item acknowledged before local acknowledgement transaction commits. Restart safely even if server import registration succeeded but its response was lost. |
| Related records | Current period/log association is by date, not parent/child FK; neither deletion cascades to the other. Keep date keys unchanged. Local journal/shadow/conflict references are recovery metadata, not server business records. If future true FK entities are added, topologically batch parents first or commit an atomic aggregate group with client IDs; do not invent them in v1. |
| ID collision / duplicate logical record | `(kind,date)` or singleton equality defines duplicates. Same payload noop; different payload conflict. Do not randomize the ID to bypass uniqueness. A malformed key mismatching payload date is rejected. A mutation ID reused with different bytes is an idempotency error, not an overwrite. Distinct users' identical dates are unrelated. |
| Local deletions / legacy schemas | Use explicit tombstones as deletion intent, never absence of a local row. Absent-server legacy tombstone can create a deletion fence via import-only delete with null base. A legacy tombstone encountering an active server row has no trustworthy server base: require review, then delete against its current revision. If both active local row and tombstone exist after an interrupted legacy write, quarantine the pair for review rather than guessing from wall time. |
| Legacy journal already acked / failed | Ignore peer ack as server evidence. Inventory actual tables and tombstones. Preserve old failed payload/error objects; reconstruct only from consistent app/shadow records, otherwise ask for review. Do not upload an error string as a log. |
| Missing/invalid fields | Versioned adapter may derive year/month from valid date and fill a documented non-destructive schema default. Missing meaningful health fields, invalid enum/date, or oversized notes require review/export; do not fabricate, silently truncate, or skip records. Invalid client timestamps may be preserved in the local backup and sent as null provenance with an explicit migration notice. |

### 8.3 User experience and rollback

Before merge show counts, destination account and backup action. During merge show acknowledged/total, conflicts and invalid items separately; allow continued offline editing and pause/resume. Offline sign-in/import initiation cannot authenticate; keep data and explain that account connection waits for internet. After success show last confirmed sync and counts, without promising closed-app background synchronization. On conflict show both values/deletion and an editable merge form; on rejection identify fields without exposing internal server errors. All states need English/Russian strings, keyboard focus and live status announcements.

No destructive cleanup until a verified export/recovery path and acknowledged server data exist, with a separate explicit user action. Rollback of the frontend must preserve v5 tables and account binding; never downgrade the database or re-enable legacy P2P against an account-bound dataset. A kill switch may pause HTTPS but must keep the compatible local CRUD/outbox implementation running.

## 9. API contract

### 9.1 Endpoint inventory

All paths below begin `/api/v1`. `Session` means an unexpired authenticated server session. Unsafe endpoints also require CSRF/Origin validation, including public authentication operations. Responses and errors are `Cache-Control: no-store`. There are no parallel online-only CRUD endpoints for tracker entities: all domain mutations use sync, so revision/receipt rules cannot be bypassed.

| Method/path | Authentication | Request → response purpose | Validation, errors, idempotency/concurrency |
| --- | --- | --- | --- |
| `GET /auth/csrf` | Public/pre-auth or Session | Establish short-lived pre-auth cookie if necessary; return CSRF token. | No account information; origin/Fetch Metadata checks and rate limit. Does not renew an expired authenticated lease; may establish pre-auth state. |
| `POST /auth/register` | Pre-auth | Email/password → generic `202 {message}`. | Email/password validation; 400/429. Duplicate email same response; unique constraint prevents duplicate users. No registration receipt containing a password. |
| `POST /auth/login` | Pre-auth | Email/password, installation UUID, device label → user/session metadata + Set-Cookie. | Generic 401 for credential failure, 400 malformed, 429 rate limit. Serial frontend submissions; a network-uncertain login should check `/auth/me` before submitting again. No body logging. |
| `GET /auth/me` | Session | Return current user, session identity, installation and expiry. | 401 expired/revoked; no user ID parameter; no-store. Read does not authorize import itself. |
| `POST /auth/session/renew` | Session | Empty body → updated idle/absolute expiry. | 401 if already expired/revoked; 403 CSRF. Row lock/recheck; repeating renewal is safe, bounded by absolute expiry. No JWT or bearer returned. |
| `POST /auth/logout` | Current cookie; already expired treated as signed out | Empty body → 204 and cookie clear. | Revoke current session; idempotent. Enforce origin/CSRF where a valid session exists; clear invalid/expired cookie without granting any access. |
| `GET /auth/sessions` | Session | List current user's sessions, label, created/last-seen/expiry/current/revoked status; no secret. | 401; paginate at 50 with a scoped opaque cursor. No client-supplied user. |
| `DELETE /auth/sessions/:sessionId` | Session | Revoke one owned session → 204. | UUID validation; foreign/unknown ID 404; already revoked owned session 204. Current-session revoke also clears cookie. Cannot revoke another user by changing path. |
| `POST /auth/password-reset/request` | Pre-auth | Email → generic 202. | Same response whether email exists; rate limits; 400 invalid syntax, 429. No tokens returned. Repeated requests controlled; old unused token invalidated on new issuance. |
| `POST /auth/password-reset/confirm` | Pre-auth | Token/newPassword → 204. | 400 invalid/expired/used token under one code; 429. Consume token, update hash and revoke sessions atomically. Lost successful response may make retry return invalid-token; UI offers sign-in, never reuses token. |
| `POST /auth/email-verification/request` | Session; **mail follow-up** | Empty body → generic 202. | Resend limit, no different response for already verified. New token invalidates prior unused token. |
| `POST /auth/email-verification/confirm` | Pre-auth or Session; **mail follow-up** | Token → 204. | Single-use, purpose-specific, expiring; invalid token 400; do not change session ownership based on a token for another account. |
| `DELETE /account` | Session + current password | `{currentPassword,confirmation:"DELETE"}` → 204. | Reauthentication/CSRF/rate limit; 401 credential failure. Lock user and account counter, revoke sessions and transactionally delete owned data. Retry cannot recreate anything; absent session requires sign-in rather than claiming failure of deletion. |
| `GET /sync/state` | Session | Epoch, current revision, supported protocol/schema, configured limits → metadata. | 401, 403 device revoked, 426 unsupported client. No health content. Does not advance client cursor. |
| `POST /sync/push` | Session | Batched mutations → committed per-mutation outcomes. | Envelope 400/413/426; epoch 409; receipt/hash mismatch 409; per-item conflict/rejection results; 429/503 retry. Exact rules in section 7. |
| `GET /sync/pull?cursor=...&limit=200` | Session | Null/omitted cursor starts at 0; opaque continuation → current-state delta page. | 400 malformed/future cursor, 409 epoch change, 426 version, 401 auth. Cursor bound to user/epoch/range; repeat safe. Protocol/schema version supplied in documented headers. |
| `POST /imports` | Session | Import UUID, manifest SHA-256, schema version, count → import status. | Count 0–100,000 technical ceiling, immutable metadata. Same ID/hash returns same import; different hash 409. Device/session ownership enforced. Empty manifest can complete immediately. |
| `GET /imports/:importId` | Session | Status/counts → resumable progress. | UUID validation; foreign/unknown 404. Counts do not replace individual mutation receipts. |
| `POST /imports/:importId/complete` | Session | Reviewed exclusions list `{mutationId,reasonCode}` (possibly empty) → completed/needs_review counts. | Locks import/account; validates all manifest items and owned receipts, accepted resolutions/exclusions. 409 if unknown/unprocessed items remain. Explicit exclusion of each rejected/conflicting item required; repeated same completion safe. ≤100 exclusions/request, request can accumulate dispositions before final completion. |
| `GET /health/live` | Public, minimal | Process liveness → 200 `{status:"ok"}`. | No database dependency, versions or secrets. |
| `GET /health/ready` | Probe access preferred | DB and required schema readiness → 200 or 503. | Bounded database query; no credentials/query errors in response. Mail outage reported operationally, not used to evict every healthy sync instance. |

Receipt disposition fields and `excluded_item_count` are defined in section 6. A resolution receipt references the original through `resolvesMutationId` and does **not** reuse its unique `(importId,importItemId)`; retain the original item identity and count there. All linkage updates are in the same push transaction. Completion with exclusions is a deliberate user decision; a 200 status never hides the excluded count.

### 9.2 Authentication/session JSON examples

Examples are contracts, not implementation code. UUIDs are illustrative, tokens are placeholders, and no user ID is accepted to establish ownership. Login request:

```json
{
  "email": "person@example.test",
  "password": "<entered password>",
  "installationId": "52f66572-51d1-44cd-a369-a919b5b623f1",
  "deviceLabel": "My phone"
}
```

Login response and equivalent `/auth/me` metadata (the credential arrives only via Set-Cookie):

```json
{
  "user": {
    "id": "1ccb1895-e5fa-4c9b-b9ba-967a8b4469a5",
    "email": "person@example.test",
    "emailVerifiedAt": null
  },
  "session": {
    "id": "69d7386c-2261-4670-8a83-a383523c241c",
    "installationId": "52f66572-51d1-44cd-a369-a919b5b623f1",
    "idleExpiresAt": "2026-10-24T12:30:00Z",
    "absoluteExpiresAt": "2026-11-23T12:00:00Z"
  }
}
```

`GET /auth/csrf` returns `{"csrfToken":"<session-bound CSRF token>"}`. Renewal returns only updated expiry metadata. Session list example:

```json
{
  "items": [
    {
      "id": "69d7386c-2261-4670-8a83-a383523c241c",
      "deviceLabel": "My phone",
      "current": true,
      "createdAt": "2026-10-24T12:00:00Z",
      "lastSeenAt": "2026-10-24T12:03:00Z",
      "idleExpiresAt": "2026-10-24T12:30:00Z",
      "revokedAt": null
    }
  ],
  "nextCursor": null
}
```

Registration/reset request response: `{"message":"If this request can be processed, follow the next account steps."}`. UI can use more natural localized wording while preserving identical responses for existing/nonexisting email. Reset confirmation request: `{"token":"<email token>","newPassword":"<entered password>"}`. Never put secrets in query logs or monitoring breadcrumbs.

### 9.3 Push contract

The API schema is separate from P2P protocol version 3. `protocolVersion:1`, `schemaVersion:1` identify the new HTTPS contract. Example with a log create and period-day delete:

```json
{
  "protocolVersion": 1,
  "schemaVersion": 1,
  "epoch": "76874352-75f4-4495-803e-ea404af499a5",
  "requestId": "fe687b5c-3bf4-4e02-8412-ad96ccb477f8",
  "installationId": "52f66572-51d1-44cd-a369-a919b5b623f1",
  "mutations": [
    {
      "mutationId": "42cd9203-fc44-431b-91bf-d7fcedcd626c",
      "kind": "logEntry",
      "entityId": "2026-10-24",
      "operation": "create",
      "expectedRevision": null,
      "payload": {
        "dateKey": "2026-10-24",
        "flowIntensity": "light",
        "symptoms": ["cramps"],
        "mood": "calm",
        "sexualActivity": false,
        "vaginalDischarge": false,
        "notes": "Example entry",
        "clientCreatedAt": "2026-10-24T11:30:00Z",
        "clientUpdatedAt": "2026-10-24T11:30:00Z"
      }
    },
    {
      "mutationId": "0d9f2c82-9eb3-4894-aac9-fc3c2f246b7d",
      "kind": "periodDay",
      "entityId": "2026-10-23",
      "operation": "delete",
      "expectedRevision": "41",
      "payload": null
    }
  ]
}
```

Create/update/restore carry a full validated entity payload; delete has null payload. Period payload is `{dateKey,clientCreatedAt?,clientUpdatedAt?}`; settings payload is `{id:"default",cycleLength,periodLength,clientUpdatedAt?}`. Log fields are as above. Provenance timestamps may be null; domain content must not be. Optional `importId` and `importItemId` appear on original manifest mutations. Optional `resolvesMutationId` links a new reviewed outcome. Import-only absent-key delete with null base is allowed only for a registered manifest tombstone; an active-row delete still requires a reviewed revision.

Response after commit:

```json
{
  "requestId": "fe687b5c-3bf4-4e02-8412-ad96ccb477f8",
  "epoch": "76874352-75f4-4495-803e-ea404af499a5",
  "currentRevision": "44",
  "results": [
    {
      "mutationId": "42cd9203-fc44-431b-91bf-d7fcedcd626c",
      "outcome": "applied",
      "acceptedRevision": "43"
    },
    {
      "mutationId": "0d9f2c82-9eb3-4894-aac9-fc3c2f246b7d",
      "outcome": "applied",
      "acceptedRevision": "44"
    }
  ]
}
```

`currentRevision` is a head hint, **not** permission to advance the local pull cursor to 44. Other devices may have authored intermediate records the client has not read. Duplicate delivery returns the saved outcome/accepted revision without allocating another revision. Rejections use the error envelope below under each result's `error`. Conflicts additionally include an account-owned `current` record or tombstone and its revision; on replay the receipt's original detected revision is fixed but `current` may reflect newer canonical state. Do not pretend replayed conflict content is frozen history.

### 9.4 Pull contract

Initial request omits cursor. Subsequent requests use the returned opaque token; the shown token placeholders represent signed account/epoch/after/through state, not raw timestamps.

```json
{
  "protocolVersion": 1,
  "schemaVersion": 1,
  "epoch": "76874352-75f4-4495-803e-ea404af499a5",
  "throughRevision": "44",
  "serverHeadRevision": "44",
  "items": [
    {
      "kind": "logEntry",
      "entityId": "2026-10-24",
      "revision": "43",
      "deletedAt": null,
      "serverCreatedAt": "2026-10-24T12:04:00Z",
      "serverUpdatedAt": "2026-10-24T12:04:00Z",
      "payload": {
        "dateKey": "2026-10-24",
        "flowIntensity": "light",
        "symptoms": ["cramps"],
        "mood": "calm",
        "sexualActivity": false,
        "vaginalDischarge": false,
        "notes": "Example entry",
        "clientCreatedAt": "2026-10-24T11:30:00Z",
        "clientUpdatedAt": "2026-10-24T11:30:00Z"
      }
    },
    {
      "kind": "periodDay",
      "entityId": "2026-10-23",
      "revision": "44",
      "deletedAt": "2026-10-24T12:04:00Z",
      "serverCreatedAt": "2026-10-23T12:00:00Z",
      "serverUpdatedAt": "2026-10-24T12:04:00Z",
      "payload": null
    }
  ],
  "nextCursor": "<signed cursor after revision 44>",
  "hasMore": false
}
```

When `hasMore:false`, reuse the completed cursor to begin the next range at its after revision and a newly captured head. When true, the continuation pins the existing through revision. Include a continuation/completed discriminator in the signed token. Bind the token to user identity; neither token nor cursor contains health content. Max page size may be lowered to satisfy bytes; never split an individual record. The local adapter maps valid client provenance to existing `createdAt`/`updatedAt`, falling back to `serverCreatedAt`/`serverUpdatedAt` when absent. These display timestamps never substitute for the revision.

### 9.5 Error envelope and client response

```json
{
  "error": {
    "code": "REVISION_CONFLICT",
    "message": "This record changed on another device.",
    "requestId": "fe687b5c-3bf4-4e02-8412-ad96ccb477f8",
    "retryable": false,
    "details": {
      "mutationId": "0d9f2c82-9eb3-4894-aac9-fc3c2f246b7d",
      "expectedRevision": "41",
      "currentRevision": "44",
      "fields": []
    }
  }
}
```

`details` is an allowlisted discriminated structure, not a raw exception. Field paths/code values are allowed; do not echo rejected notes, passwords or email existence. For per-item results the same `error` object accompanies `outcome:conflict|rejected`; current domain content, when needed, is returned separately and only to the owning user.

| Condition | Client behavior |
| --- | --- |
| Network failure, timeout, 408, 429, 502/503/504, transient 500 | Retry immutable mutation IDs with backoff/jitter; honor Retry-After. Surface sustained failure without deleting outbox. |
| 401 `SESSION_EXPIRED` / `SESSION_REVOKED` / `AUTH_REQUIRED` | Pause sync, keep offline data, request sign-in. Do not repeatedly renew an expired session or put login redirects in local CRUD. |
| 403 `CSRF_INVALID` | Fetch CSRF once and retry; if still rejected, stop and surface session/security error. |
| 403 `DEVICE_REVOKED` / `ACCOUNT_DISABLED` | Stop automatic sync; require user action/new permitted session. |
| 400/422 `VALIDATION_FAILED`, unsupported entity, invalid payload | Persist rejected mutation and original content; show repair/export UI. New corrected mutation ID, never automatic retry of unchanged invalid content. |
| 413 `PAYLOAD_TOO_LARGE` | Split batches under limits with same per-item IDs. Single oversized record needs correction/export, not infinite retry. |
| Per-item `REVISION_CONFLICT` / `LOGICAL_RECORD_CONFLICT` / `DELETE_UPDATE_CONFLICT` | Preserve candidates and show review. Do not retry by replacing expectedRevision automatically. |
| 409 `IDEMPOTENCY_KEY_REUSED` | Stop affected item; indicates mutation corruption/bug or malformed import. Preserve backup, log content-free diagnostic and require repair. |
| 409 `SYNC_EPOCH_CHANGED` | Controlled full rebase from section 7; no outbox deletion. |
| 400 `CURSOR_INVALID` | Stop cursor advancement, fetch state and offer safe rebootstrap; never silently set cursor to current server head. |
| 426 `CLIENT_UPGRADE_REQUIRED` | Pause network sync, keep supported local editing/export, show AppUpdateService update action. No forced reload during a write. |
| Resource 404 | Explain unavailable resource where appropriate; never infer another account's existence. |

## 10. Angular integration plan

### 10.1 Authentication and API boundary

- Add proposed `src/app/core/auth/` services/models/interceptor and lazy `src/app/pages/auth/` routes for registration, sign-in, forgotten password and reset; add verification after email setup. Use Reactive Forms, standalone/OnPush and translated validation. Auth forms must remain reachable even when cycle settings are missing.
- Add `provideHttpClient` with bounded API/CSRF/error interceptors in [app.config.ts](/Users/karinaibragimova/Desktop/papka/tracker/src/app/app.config.ts), plus a same-origin `/api/v1` configuration. Restore session asynchronously after local database initialization; a slow/offline `/auth/me` must not block app bootstrap. Keep authenticated, unauthenticated, unknown/offline and pending-logout states distinct.
- Auth guards apply only to remote account/session management screens. Existing calendar/home/profile routes retain offline behavior. Resolve fresh-device import/bootstrap before making a setup decision, while permitting offline setup if the server is unavailable. Do not replace `requireCycleSettingsGuard` with a network guard.
- Add a generated, framework-neutral API model/client boundary under proposed `src/app/core/api/`. Runtime-validate sync responses before saving them, including schema/epoch/revisions/kind/payload identity. TypeScript types alone are insufficient for persisted remote data.
- Show current account, session list/revoke, sign-out, reset link and account deletion in the profile/account area. Never prefill another account's import consent from a stale local label.

### 10.2 Data and synchronization services

- Extend [tracker-db.ts](/Users/karinaibragimova/Desktop/papka/tracker/src/app/core/db/tracker-db.ts) additively. Extract a small local mutation repository from [SyncStorageService](/Users/karinaibragimova/Desktop/papka/tracker/src/app/core/sync/sync-storage.service.ts) so one transactional method writes app data and the appropriate journal. Keep P2P transport code isolated, not responsible for server acknowledgements.
- Add proposed `ServerSyncCoordinator`, `SyncApiClient`, `ServerOutboxRepository`, `LocalImportService`, `BackupService` and a focused conflict service under `core/sync/`/`core/services/`. Do not spread orchestration into Calendar or Profile. Preserve the current `saveEntry`, `saveCycleSettings` and calendar toggle contracts so ordinary UI edits stay local.
- Preserve `liveQuery` → signals as the UI notification mechanism. Server pull writes go through a remote-application transaction that does not enqueue itself as a local change. Explicitly avoid the echo loop of writing a pulled row with `recordLocalUpsert()`.
- Adapt [SyncStateService](/Users/karinaibragimova/Desktop/papka/tracker/src/app/core/sync/sync-state.service.ts) or introduce a separate HTTPS state model. Expose `offline`, `pending`, `syncing`, `synchronized`, `failed`, `conflict`, plus orthogonal authentication/import status, counts and last confirmed sync. A zero pending count alone does not imply synchronized if there are conflicts, invalid items or unconsumed pull pages.
- Refactor [sync-panel.component.ts](/Users/karinaibragimova/Desktop/papka/tracker/src/app/shared/components/sync-panel/sync-panel.component.ts) so viewing profile no longer starts PeerJS for an HTTPS workspace. Reuse its conflict summary/focus patterns with structured HTTPS conflict models; do not parse the old change format as if it contained server revisions.
- Add a period-history invalidation/recalculation subscription for [CyclePrediction](/Users/karinaibragimova/Desktop/papka/tracker/src/app/core/services/cycle-prediction.ts). Keep expensive recomputations coalesced and derived cache writes out of the outbox.

### 10.3 Update, storage and accessibility compatibility

Keep v4 stores/data; make v5 opening atomic, restartable and verified against historical IndexedDB fixtures with manual browser upgrade checks. On `versionchange`, close old Dexie connections and show an update-required message. A blocked upgrade should explain which tab needs reload; never delete the database to unblock it. A schema upgrade should cause old v4 bundles to fail safely with a version error, not continue writing unjournaled rows. Manually check old installed service-worker clients explicitly; an older build cannot safely roll back a database-aware new frontend.

API DTO/schema evolution must be additive through the supported transition window. Advertise protocol/schema limits in `/sync/state`; use 426 for incompatible clients. Preserve fields a supported older client does not edit; when a new field cannot safely survive old whole-record writes, require that client to upgrade before sync. Do not treat unknown future fields as permission to null them.

Update [ngsw-config.json](/Users/karinaibragimova/Desktop/papka/tracker/ngsw-config.json) to cache essential EN/RU translation resources and keep `/api/**` out of navigation fallback/data caches. Return JSON API errors through the proxy, never `index.html` for failed API requests. Leave the app shell available offline. Retain [AppUpdateService](/Users/karinaibragimova/Desktop/papka/tracker/src/app/core/services/app-update.service.ts)'s explicit reload, waiting for local writes to settle before activation. Network sync may resume afterwards from durable state.

Account binding is retained after logout and across offline sessions. A different authenticated user must receive an account-mismatch screen before any pull/push. V1 may require an explicit export-and-reset local-workspace flow to switch accounts; its destructive step needs explicit UI confirmation and cannot run merely because a login succeeds. Server-side authorization and local binding checks are separate safeguards.

Use [en.json](/Users/karinaibragimova/Desktop/papka/tracker/public/assets/i18n/en.json) and [ru.json](/Users/karinaibragimova/Desktop/papka/tracker/public/assets/i18n/ru.json) for all new strings. Auth/import/conflict views need labels, visible focus, keyboard operation, appropriate dialog focus return, polite live progress, error summaries and AA contrast in both themes. Run AXE on these workflows; color alone cannot convey sync state.

## 11. Backend module structure

Proposed layout, kept outside the Angular compilation tree:

```text
backend/
  package.json, package-lock.json, tsconfig.json, nest-cli.json
  .env.example
  src/
    main.ts                         # /api/v1, validation, limits, security headers
    app.module.ts
    config/                         # validated environment; fail closed
    database/                       # TypeORM DataSource, migrations, repositories
    auth/                           # registration/login/reset/session guard/CSRF
    users/                          # current user, account deletion
    devices/                        # installation/session association
    mail/                           # provider adapter and templates
    tracker/                        # three entity schemas and domain validation
    sync/                           # revision lock, push/pull, receipts, conflicts
    imports/                        # manifest/count/disposition lifecycle
    health/                         # liveness/readiness
    common/                         # error filter, request IDs, privacy logging
  test/                             # real PostgreSQL integration fixtures
  compose.yaml                      # optional local PostgreSQL/mail test sink
```

Use constructor injection on Nest providers where idiomatic; the repository's Angular `inject()` convention applies to Angular code, not a prohibition on Nest DI. Controllers validate/delegate; `SyncService` owns the transaction boundary and passes a transaction manager to repositories. Auth guards attach a trusted principal; never accept arbitrary owner IDs in repository DTOs. OpenAPI documents discriminated sync payloads, bigint strings and cookie/CSRF requirements. No generic repository endpoint that can bypass the sync transaction.

## 12. Security and operational requirements

### 12.1 Validation and privacy boundaries

Global DTO validation must transform only deliberate types, whitelist/reject unknown fields, reject prototype/object-shape abuse and enforce nesting/array/string sizes before expensive work. Validate UUIDs, exact real date keys, kind/payload-key correspondence, booleans, supported enums and unique symptoms. Reject NaN, fractional or overflowing lengths and malformed revisions. Bound login/reset bodies to 16 KiB; sync request to 256 KiB decompressed and 100 mutations, records to 24 KiB; limit pull output to 200 rows/512 KiB and push outcomes to 3 MiB. Match reverse-proxy and application limits and reject compression bombs. Limit concurrent password-hash work and request duration.

Return no health content in logs, error details, traces, URLs or metrics labels. Log request ID, route template, status, duration, byte/count totals, outcome code, a pseudonymous account identifier and sync conflict/retry counts. Disable ORM parameter/body/cookie/authorization logging in production. Redact reset/verification tokens from URL/access logs, use `Referrer-Policy: no-referrer`, and avoid third-party scripts on auth pages. Store session/reset verifiers as hashes; keep application and backup encryption keys in the host secret manager, never the frontend bundle.

### 12.2 HTTPS, proxies and deployment

- Terminate HTTPS at a trusted reverse proxy with automatic certificate renewal. Send HSTS after HTTPS deployment is verified, CSP appropriate to Angular, `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, restrictive referrer policy and reasonable permissions policy. Deploy CSP in report-only first if existing assets need evaluation; do not add unsafe script exceptions by default.
- Proxy `/api/**` before SPA fallback. Restrict trust-proxy to known proxy hops/IPs so attackers cannot spoof rate-limit addresses or secure-cookie decisions. Keep database/private ports inaccessible from the public network.
- Default one API instance, a bounded database pool and managed PostgreSQL in an accessible region. Multiple instances still work because sessions/receipts/counters/rate limits are in PostgreSQL. No sticky sessions required. Apply per-account transaction timeouts and a global pool limit; do not wait on email/network calls while holding sync locks.
- Readiness checks database connectivity and compatible migration version; liveness checks process health. Gracefully stop admitting requests on shutdown and allow short active transactions to finish. A process crash before commit rolls back; after commit a client retries by mutation ID.
- Mail delivery occurs after token transaction commit. Initial small-app implementation may send through the provider directly; if delivery fails, allow a throttled reset resend and emit content-free operational alerts. Do not return a success token or leave a DB lock open for provider delivery. Durable mail queues are deferred unless actual delivery reliability requires them.

### 12.3 Proposed `.env.example` contents

Create this file during implementation, not as part of this plan. Empty secret values are intentional; production startup validation must reject missing values. Commit `.env.example`, add real `.env` variants to `.gitignore`, and use separate test/development credentials.

```dotenv
NODE_ENV=development
PORT=3000
API_PREFIX=/api/v1
DATABASE_URL=
DATABASE_POOL_MAX=10
APP_ORIGIN=https://tracker.example.test
PUBLIC_APP_URL=https://tracker.example.test
TRUSTED_PROXY_CIDRS=
CSRF_HMAC_SECRET=
CURSOR_SIGNING_SECRET=
RATE_LIMIT_HMAC_SECRET=
SESSION_IDLE_SECONDS=1800
SESSION_ABSOLUTE_SECONDS=2592000
RESET_TOKEN_TTL_SECONDS=1800
VERIFY_TOKEN_TTL_SECONDS=86400
ARGON2_MEMORY_KIB=19456
ARGON2_ITERATIONS=2
ARGON2_PARALLELISM=1
SYNC_MAX_MUTATIONS=100
SYNC_MAX_REQUEST_BYTES=262144
SYNC_MAX_PAGE_ITEMS=200
SYNC_MAX_PULL_RESPONSE_BYTES=524288
SYNC_MAX_PUSH_RESPONSE_BYTES=3145728
MAIL_TRANSPORT=smtp
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASSWORD=
MAIL_FROM=
EMAIL_VERIFICATION_ENABLED=false
LOG_LEVEL=info
```

Pin Node/package versions in backend tooling and verify compatibility in CI. Frontend environment contains only public API path and feature flags. Development should use an Angular proxy to Nest; a local HTTPS setup exercises production cookies. An explicit localhost-only HTTP cookie configuration may be used for developer convenience, with startup refusal outside development. Optional Compose PostgreSQL uses a named persistent volume and test mail sink; its documented reset commands must respect the repository prohibition on `rm`/`rmdir`.

### 12.4 Migrations, backups, deletion and retention

Apply versioned reviewed TypeORM migrations as a controlled deployment step, before code relying on new columns. Use expand/backfill/contract changes; disable automatic schema sync. Test migration on a restored representative database and record rollback compatibility. Keep frontend schema/HTTPS feature rollout separable; a frontend rollback cannot undo committed account data or IndexedDB upgrades.

Use encrypted automated daily backups plus point-in-time recovery where available; proposed target RPO ≤15 minutes and RTO ≤4 hours, to be validated against hosting budget. Retain backup snapshots 30 days initially. Perform restore drills before launch and at least quarterly; verify ownership, constraints, receipts, tombstones and session invalidation. After a restore, invalidate sessions and rotate sync epochs before reopening traffic so clients reconcile instead of trusting cursors ahead of restored data.

Account deletion transaction locks the user and sync state, revokes sessions and deletes all owned domain rows, tombstones, receipts, imports, tokens and devices; no orphaned health content. In-flight sync rechecks account/session validity under the relevant lock before commit. Deletion returns only after commit. Local data removal remains a separate explicit choice; offline devices cannot be remotely guaranteed erased and must pause when they next receive auth/account failure. Maintain a restricted deletion ledger containing only opaque account ID/time until relevant backups expire, and replay deletions before any restored backup is exposed. Do not restore deleted accounts from backups inadvertently. Explain the backup expiry window in product privacy text.

Proposed retention: application operational logs 14 days, security events 30 days, aggregate metrics 90 days without content/account labels. Expired credential material is purged promptly; compact tombstones/receipts last until account deletion. Local recovery exports are user-controlled sensitive files and should not be uploaded to diagnostics. Database encryption at rest and HTTPS protect transport/storage but are not end-to-end encryption; the operator can read server data. Product consent/privacy documentation must describe that accurately; jurisdiction-specific requirements remain an operator decision.

## 13. Testing strategy

This plan does not claim any test passed. Implementation must establish a baseline first. Follow AGENTS.md on failure: read logs, ask the human developer for assistance and record the error details there; do not blindly patch unrelated code. Existing historical failures should be classified rather than counted as new regressions. For this documentation-only task, do not modify AGENTS.md or run a known-broken app suite merely to produce a plan.

### 13.1 Unit tests

- Backend domain validators: all enums, real dates/leap days, integer/string boundaries, immutable kind/key, unknown properties, byte limits and Unicode notes. Canonical equality ignores timestamps but preserves meaningful false/empty values.
- Auth: Argon2 parameter policy/rehash decision, password limits, token hashing/expiry, generic failures, CSRF/session lease rules. Use injected clocks/random providers for expiry tests; never weaken production hashing globally for tests.
- Sync: create/update/delete/restore state machine, exact revision checks, duplicate identical logical records, stale differing values, deletion fences, invalid imports, receipt hash mismatch, resolution links and excluded-item accounting.
- Angular coordinator: request-result connectivity, backoff/jitter bounds, Retry-After, single flight/rerun, cross-tab lease takeover, account-generation cancellation, no repeated 401 loop, pending logout taking precedence over restoration, acknowledgement versus pull-cursor distinction.
- Local repository: one transaction for data/outbox/sequence; remote application produces no outgoing echo. Existing service tests should continue using mocked `db`/`liveQuery`, waiting for signal emissions rather than synchronous assumptions. Do not rely on jsdom providing IndexedDB.

### 13.2 PostgreSQL integration tests

Use a real isolated PostgreSQL database, preferably the same major version as production, with migrations applied from empty and previous schema. SQLite/mock repositories cannot verify the critical locks/constraints. Test through Nest HTTP handlers and repositories with independent database connections:

1. Registration/sign-in, duplicate email generic response, invalid credentials, cookie flags, pre-auth session replacement, `/me`, CSRF/Origin failures and rate limits.
2. Renewable idle lease within absolute limit, expiry refusal, logout, other-device session revocation, password-reset expiry/single use, concurrent token consumption and all-session revocation on reset. Add verification tests when enabled.
3. User A cannot access B's same-date rows, mutation IDs, import IDs, sessions or cursors. Test extra `userId` properties and a valid-looking installation ID from another user. Inspect both responses and database state.
4. Repeat identical mutations before/after process restart and after lost responses: one state transition, one receipt, no extra revision/count. Same UUID with changed payload fails.
5. Two devices update the same base simultaneously: exactly one different value commits, other yields conflict; no timestamp manipulation changes the result. Test identical-value noop, disjoint-field review and a third edit during manual resolution.
6. Delete/update in both transaction orders; stale create against tombstone; explicit restore; same-date period/log remain independent. Tombstones have no note/symptom payload after deletion.
7. Batch with valid/invalid/conflicting items commits outcomes and valid subset atomically. Inject failure before commit, after commit/before response and during import count updates. Replay must recover exact item accounting.
8. Revision ordering: hold account lock in transaction A while transaction B waits; rollback A, then commit B; no skipped committed records or leaked uncommitted head. Different users can progress independently.
9. Pull >200 records and >512 KiB across pages; empty page, repeated cursor, malformed/foreign/future cursor, bigint beyond `Number.MAX_SAFE_INTEGER`, concurrent row updates moving beyond a fixed through revision, and tombstone arriving during pagination. Drain next range to prove convergence.
10. Import interrupted after several batches, ID/hash collision, identical/differing logical duplicates, legacy tombstone conflict, corrected rejected item, linked resolution, explicit exclusion and repeated completion. Counts match the immutable manifest, not request attempts.
11. Account deletion racing sync/token renewal and backup restoration procedure: no post-delete writes, sessions invalidated, account ledger reapplied, epochs changed.

### 13.3 Manual verification

Use manual checks for browser-specific behavior, supported by the unit and PostgreSQL integration coverage above:

- Open historical IndexedDB fixtures and confirm that upgrading preserves records, recovery candidates and the `TrackerApp` database name. Check blocked upgrades with an older tab and service-worker version.
- Follow the manual acceptance scenarios in section 16 for first import, offline use, reconnection, interrupted transfers, conflict review and account isolation.
- Check offline logout and different-account sign-in for clear messaging and preserved local data; confirm that account-bound datasets cannot start legacy PeerJS synchronization.
- Run AXE and keyboard checks in both themes and EN/RU for authentication, import, conflict and account screens. Check offline translation availability and that API responses are not cached or replaced by the SPA fallback.

### 13.4 Verification commands and gates

Existing focused frontend command: `npm run test:run -- src/app/core/sync src/app/core/services/cycle-settings.service.spec.ts src/app/core/services/profile-settings.spec.ts src/app/core/services/app-update.service.spec.ts`. Add the new auth/import/coordinator specs to the focused run. Run `npx tsc --noEmit -p tsconfig.app.json`, then the production build under a verified supported/pinned Node version. The recorded exit-134 issue is a baseline investigation item, not permission to skip the production build gate.

Define backend scripts for typecheck, unit, integration and build. Existing root `test:run` searches only `src`, so backend tests must have an explicit command. Introduce lint tooling only as a scoped setup task; do not pretend `npm run lint` currently exists. Final release gates: focused unit regressions, backend auth/ownership/concurrency integration tests, manual migration/offline checks, AXE, build, deployment smoke and restore rehearsal.

## 14. Phased implementation roadmap

Dependencies are explicit; authentication/backend and local journal work can be developed independently after phase 0, but must converge before importing any real user data. Each row is a reviewable task, not an instruction to implement in this planning change. Paths in this table are proposed repository-relative modules unless already cited above.

| Task / dependencies | Clear outcome | Likely files/modules | Verification | Migration / rollback considerations |
| --- | --- | --- | --- | --- |
| **0A. Baseline and decisions** — none | Confirm hosting/mail/session policy, onboarding intent, limits; recover old Dexie schemas and catalog test/build baseline. | Existing configs/tests; new implementation ADR/fixtures later. | Reconcile source vs README/old plan; run selected baseline with failure procedure. | No data changes. Block production until unknown historical upgrade paths have fixtures. |
| **0B. Protocol fixtures** — 0A | Approve identity, revision, noops/conflicts, immutable receipts, pagination and import disposition contracts. | Proposed backend DTO/OpenAPI files; Angular contract fixtures. | Walk two-device races, deleted-row resurrection, account mismatch and interrupted import examples. | Version contract before any client/server rollout; no legacy protocol reinterpretation. |
| **1A. Backend/database foundation** — 0A/0B | Nest package, PostgreSQL schema/migrations, health, config validation and transaction-scoped repositories. | `backend/`, optional `backend/compose.yaml`, scoped root scripts/docs. | Migrate empty DB and fixture DB; typecheck/build; constraints and ownership repository tests. | Additive migrations; back up before deployment; rollback app while retaining new tables. `synchronize:false`. |
| **1B. Auth and mail** — 1A | Registration/login/session/CSRF/reset/device sessions/account deletion; production reset email. | `backend/src/auth`, `users`, `devices`, `mail`, common guards, `.env.example`. | HTTP integration for cookies, generic errors, expiry/renewal/reset/revocation, throttling and account deletion. | Initially feature gated; revoke sessions on rollback or secret compromise; no tracker-data deletion on auth failure. Verification may remain disabled until mail readiness. |
| **1C. Local transaction and recovery foundation** — 0B | Additive Dexie upgrade, stable UUID outbox, backup export/restore validation and account binding. | `tracker-db.ts`, extracted mutation repository, `SyncStorageService`, new backup/import models. | Manual old-schema browser upgrade and export→validated restore round trip; unit tests for transaction failure/quota handling. | Preserve legacy stores and DB name; compatible local-only build is rollback target, not v4 binary. No automatic source cleanup. |
| **2A. Push/receipts/conflicts** — 1A, contracts 0B | Account-locked revisions and atomic per-item results, tombstones, resolution links. | `backend/src/tracker`, `sync`, receipt entities. | Duplicate replay, concurrent writes, batch rollback, delete/update, spoofed ownership; verify accepted revision order. | Start behind sync feature flag; receipts persist across disable/redeploy. Do not purge tombstones. |
| **2B. Pull/cursors/bootstrap** — 2A | Bounded latest-state delta pages and epoch-aware bootstrap. | `backend/src/sync`, cursor signing/config; API client models. | Concurrent-pagination and stale/foreign/future-cursor tests; two-user isolation. | Preserve epoch unless intentional rebase/restore; signing-key rotation plan must avoid treating valid old cursors as completed sync. |
| **2C. Angular auth and coordinator** — 1B/1C/2A/2B | Optional account UI, session restoration, outbox delivery, pull application, no overlap, offline status. | `core/auth`, `core/api`, `core/sync`, `app.config.ts`, `app.routes.ts`, profile/sync panel/i18n. | Offline CRUD + reconnect, lease overlap, 401/403, lost ACK, local edit during request, prediction invalidation. | Gate network transport; disabling it leaves outbox and local store intact. Never wipe data on logout/session expiry. |
| **3A. Resumable first merge** — 1C/2C | Manifest/import API, preview, conflict/error repair, acknowledged completion and recovery. | `backend/src/imports`, local import service/UI, conflict view, backup service. | All six requested import cases plus corrected/excluded records; crash after any server/local boundary. | Export first; retain candidates and markers. Resume original IDs; no reverting to destructive full snapshot replacement. |
| **3B. PeerJS and service-worker transition** — 3A | Exclusive transport gate and safe older-client upgrade behavior. | `PeerSyncService`, `SyncConnectionService`, sync panel, `AppUpdateService`, `ngsw-config.json`, API-version gates. | Anonymous P2P unit regressions, transport-gating and stale-callback unit tests; manual old-tab upgrade and offline shell checks. | Keep legacy data, not an active bridge. Rollback to new-schema local-only mode. Remove dependency only in a later release. |
| **4A. Production security/operations** — 1B/2B/3B | Proxy/HTTPS/security headers, validated secrets, backup/restore and privacy retention runbooks. | Deployment config, backend operations scripts, `.env.example`, CI definition when provider selected. | Target-network HTTPS/email probes, readiness/shutdown, restore with epoch/session reset, log redaction review. | Staged deployment; database backup before migrations; restore deleted-account ledger; rollback proxy/API independently while clients remain offline-capable. |
| **4B. Release gate and pilot** — all above | Small opt-in rollout with observable import/sync reliability and accessible UI. | Focused unit/integration tests, accessibility checks, feature flags. | Unit/integration/build gates and manual acceptance checks from sections 15–16; monitor failure/conflict/latency without content. | Kill switch stops HTTPS only; preserve pending operations and recovery export. No automatic database downgrade or tombstone purge. |
| **5. Follow-ups** — successful pilot | Verification if still deferred, PeerJS removal, measured retention/merge improvements. | Auth mail routes, legacy transport files, later migrations. | Verify users' remaining legacy datasets and compatibility window before removal. | Explicit rollout notice and backups; no contract/retention change without a stale-client recovery path. |

First production account-sync release comprises phases 0–4. Email verification may remain the explicitly marked mail-dependent follow-up, but functional password reset, account isolation, local migration and recovery cannot be skipped. Avoid expanding the release with social identity providers, real-time transports or administration features.

## 15. Acceptance criteria

- Repository integration preserves actual `TrackerApp` data, all three synced entity types, date keys, zero-based local month conversion, singleton settings, local preferences and derived prediction behavior.
- Every local domain mutation is durable with its journal entry or fails visibly as one unit; no network dependency is introduced into local CRUD.
- All server data access is scoped to the authenticated user; installation IDs, cursors and request body identifiers never grant another account's access.
- Registration/login/reset/session renewal/logout/list/revoke work with secure cookies, CSRF, hashing, generic auth failures and rate limits. Production password-reset mail is delivered and tested.
- Push replay cannot create extra domain changes/revisions/import counts. Acknowledgements never advance the pull cursor past unseen records. Cursor/data commits are atomic locally, and commit-order revision allocation is atomic server-side.
- Conflict and delete/restore policies match section 7 under simultaneous offline edits. No browser clock controls the winner, and no candidate disappears without acknowledgement or a recorded user disposition.
- Initial import is consented, resumable and recoverable; markers reflect acknowledged outcomes, not attempts. Invalid and conflicting records remain visible, with export available. Different-account login cannot silently reassign local data.
- New-device bootstrap and concurrent pull pagination converge; tombstones prevent old-device resurrection. API incompatibility/epoch changes pause safely and preserve unsent work.
- Account-bound data is unreachable from legacy P2P application paths. Anonymous transition P2P remains tested until removed.
- Operational deployment has HTTPS, migrations, restore-tested backups, redacted logging, health/readiness and appropriate region reachability checks. New auth/import/conflict views pass AXE/keyboard/AA checks in both themes/languages.

## 16. Risks, trade-offs, and deferred features

- **Sensitive central storage:** introducing a backend changes the privacy model. The default server can read health data; transport/at-rest encryption is not E2EE. E2EE would materially change recovery, validation and conflict design and is a separate product decision.
- **Natural keys:** date/singleton IDs fit this repository and avoid duplicate rows. Supporting several logs per date later requires a deliberate UUID entity/schema/API migration; do not accidentally loosen today's uniqueness while adding sync.
- **Conservative conflicts:** whole-row review can interrupt disjoint edits, but is simpler and preserves candidates. Automated field-aware merges, symptom-set CRDTs and collaborative editing are deferred until evidence justifies them.
- **Latest-state pull:** intermediate edits are coalesced, so this is not an audit-history product. A row updated beyond a page watermark appears in the next range. Tests must enforce that range-draining behavior before displaying synchronized.
- **Permanent compact metadata:** retaining tombstones/receipts trades small storage growth for safe arbitrary offline retries. Account quotas and storage metrics are needed; cleanup cannot be added as a casual TTL job. No automatic content-history archive is retained server-side.
- **Single-account browser workspace:** deliberately limits account switching to avoid ownership leaks. A future per-account database/workspace selector is possible, but must isolate reactive queries, outboxes, caches and exports.
- **Session expiry:** an old offline installation may need sign-in when connectivity returns. Offline edits still work; increasing idle duration is an explicit security/usability trade-off, not an excuse to store a bearer token in IndexedDB.
- **Browser storage and old releases:** eviction, shared browsers, quota and historical migrations remain real risks. Export/restore, manual browser upgrade checks and a compatible local-only rollback are required. Existing test/build issues need a verified baseline before rollout.
- **Regional reliability:** HTTPS removes dependence on WebRTC signaling/ICE/TURN, but hosting/DNS/email services may still be blocked or unavailable. Choose and test the complete deployment from target regions; do not promise universal reachability.
- **Deferred:** social login, admin panels, account sharing, WebSockets, microservices, event buses, push notifications, guaranteed closed-app background sync, field-level automatic merges, full audit history, tombstone GC, multiple logs per date and automatic multi-account switching. Email verification is conditional as described, while password reset is essential.

### Concrete manual acceptance scenarios

1. **Existing offline user → registration → second device:** seed an old supported IndexedDB dataset with period days, settings and logs, including peer-acked history. Register/sign in, approve the merge, export recovery data, and finish import. Sign in on a clean second device and drain bootstrap. The three business datasets match; first-device language/theme remain local and no original record was cleared merely because upload began.
2. **Offline edit → reconnect:** sign in on both devices, disconnect one, edit a daily log and reload offline. Reconnect, renew/sign in if needed, push and pull. The other visible device receives the committed value on its next sync; the originating local edit remained usable throughout.
3. **Interrupted import/sync → retry:** interrupt after a server batch commits but before the client receives/records its response; separately interrupt a local pull transaction. Restart and retry. Each mutation/import item is counted once, no duplicate daily records appear, no accepted change is lost, and the cursor does not skip data.
4. **Simultaneous offline edits:** both devices edit the same log from revision R, with deliberately skewed clocks. One commits; the other shows both candidates as a conflict. A reviewed merge submits against the current revision. Repeat with deletion versus update and with a third edit during review; no silent overwrite or resurrection occurs.
5. **Ownership attack:** authenticate as user A, change entity dates, device IDs, import/session IDs, cursor contents and injected owner fields to values associated with user B. Requests either remain scoped to A or fail generically; B's data is neither returned nor changed.
6. **Backend unavailable:** block all API requests, then open the cached app and perform calendar/settings/log reads and writes, including reload. Data and pending mutations persist, status explains offline/unavailable sync, auth does not block local use, and synchronization resumes safely when the backend returns.
