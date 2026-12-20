# Tracker backend foundation

This is a separate NestJS package. The Angular app stays in the repository root and does not depend on Docker or these backend dependencies.

## Local setup

Use Node 24.17.0 (`.nvmrc`; the package accepts Node 24.15–24.x). Run commands from `backend/`:

```sh
npm ci
docker compose up -d --wait postgres
export DATABASE_URL=postgres://tracker_test:local_test_only@127.0.0.1:55432/tracker_test
npm run migration:run
npm run typecheck
npm run build
npm run test:config
npm run test:contracts
npm run test:postgres
npm run start
```

The Compose service is optional; point `DATABASE_URL` at a separate PostgreSQL database instead. `test:postgres` requires `NODE_ENV=test` (set by the script), applies pending migrations to that **test** database, and rolls back all synthetic test rows. Do not point it at production. The Compose volume persists until deliberately retired; no database reset is part of normal development.

Use `npm run config:check` to validate deployment environment before starting. Copy `.env.example` to a local `.env` and supply secrets outside Git. Production requires a PostgreSQL URL, HTTPS origin, trusted proxy CIDRs and distinct HMAC secrets. SMTP credentials are required when `MAIL_TRANSPORT=smtp`. Account endpoints are disabled by default. Email verification is deferred and `EMAIL_VERIFICATION_ENABLED=true` is rejected until implemented.

The [current MVP plan](../docs/plans/mvp-launch-status.md) defers password recovery and mail provisioning. With `MAIL_TRANSPORT=disabled`, production does not require SMTP credentials and both password-reset endpoints return 404 without token or mail side effects. Enable `AUTH_ENABLED=true` only after the client, tracker-data recovery and sync release checks pass. Existing SMTP/reset instructions below apply to testing or the later enabled feature.

The local sync API has been verified, but its release remains incomplete and production use is prohibited. `SYNC_API_ENABLED` defaults to `false` and requires `AUTH_ENABLED=true` in development or test. Pull requires `X-Sync-Protocol-Version: 1` and `X-Sync-Schema-Version: 1`; its signed cursor is scoped to the session's account and epoch. Registration and sync writes can be paused using `REGISTRATION_PAUSED` and `SYNC_WRITES_PAUSED`. Applied ordinary deletes and account deletion remain available while paused; at the account quota, applied ordinary deletion may increase durable tombstone/receipt metadata. Quota measures the UTF-8 bytes of PostgreSQL `row_to_json` for account sync state, domain rows, receipts and imports; `SYNC_ACCOUNT_BYTES_LIMIT` may lower but not exceed 100 MiB. `ACCOUNT_LIMIT` may lower but not exceed 100. Both checks run under database locks.

Import registration requires `importId`, lowercase hex `manifestHash`, `sourceSchemaVersion` and `expectedItemCount`. Its manifest hash is SHA-256 of canonical JSON: an array sorted by lowercase `importItemId`, each entry `{itemId, mutationId, requestHash}` with lowercase UUIDs. `requestHash` is lowercase SHA-256 hex of canonical JSON `{epoch, installationId, mutation}` for the original immutable mutation including `importId` and `importItemId`, excluding the batch request ID. Canonical JSON recursively sorts object keys, preserves array order and has no whitespace. Completion recomputes this digest from original receipts; resolutions do not change the manifest. The client must persist this manifest and original bodies before registration. Run `npm run test:sync-primitives` and, against a dedicated test database only, `DATABASE_URL=... npm run test:sync-read` and `DATABASE_URL=... npm run test:sync-quota`.

Each push batch commits independently. `IMPORT_MANIFEST_MISMATCH` is a non-retryable 409 at completion: earlier commits and receipts remain in the account, and the import is not completed. It does not prove membership before applying a batch. Stage 5 must stop automatic completion retries, clearly show partial application, and retain the frozen manifest, exact mutation bodies and IDs, local candidates and backup. Reuse the existing import and IDs only when its frozen original set, account, installation and epoch can be recovered and missing original items can still be submitted; replay the same bodies to recover receipts. Once all original item slots are committed and their digest differs from the immutable registered hash, retrying or re-registering that ID cannot repair it.

If the original set is unavailable or already differs, the user must explicitly review recovery: export a backup, sign in to the same account and installation, read import progress, replay known immutable operations for their results, and drain pull to compare current server revisions and tombstones with retained local candidates. Only after review and confirmation may the client create a new import and fresh IDs for remaining candidates. Use create with a null base for an absent record, or a reviewed current revision for an explicit update/delete/restore; treat changed server data as a conflict and review again. Never automatically rebase, replace the old hash, discard data, mark the old import completed or assume a retry corrected it. The old import and receipts remain available for audit and recovery.

Replaying the exact original import mutation returns `importDisposition` for a conflict or rejected receipt: `accepted`, `excluded`, or `unresolved`. An accepted disposition also returns `resolvedByMutationId` when available. This is scoped to the authenticated owner and the replayed mutation, and does not change the stored receipt. `accepted` and `excluded` are final dispositions. Clients must not infer an individual exclusion from aggregate import counters; if the disposition is absent, unresolved or the original receipt cannot be confirmed, recovery must not send that candidate. An accepted disposition does not reveal the selected payload: recovery must verify a saved confirmed decision body and its hash against `resolvedByMutationId`, or stop and preserve later edits.

The reproducible UTF-8 fixture [test/manifest-vector.json](test/manifest-vector.json) contains exact input, request digest and manifest digest, including Cyrillic, a quote and newline. Sort keys by JavaScript UTF-16 code units; serialize with JavaScript JSON string escaping and number formatting, preserve array order, encode UTF-8 and hash with SHA-256. Keep original string values and UUID casing in each mutation/request hash, and use lowercase UUIDs in the manifest entries sorted by item ID. Send the exact frozen bodies after restart; a new batch `requestId` is excluded from the digest. The client must implement and verify this fixture before import integration.

Migrations are controlled with `npm run migration:show` and `npm run migration:run`. Schema synchronization and automatic migration execution are disabled. The migrations have no destructive down path. Readiness requires all migrations registered by the application to have been applied. Deploy a migration before code that uses its tables, and roll back application code without dropping account data.

`npm run contracts:generate` writes `openapi/openapi.json` and `openapi/api-types.ts`. The schemas include the v1 sync envelope and payloads for subsequent endpoint implementations. `PushEnvelopeDto` validates envelope structure, receipt identity, UUIDs, revisions and per-mutation size. The future push handler must call `validateMutationPayload` for each structurally valid item and persist semantic failures as rejected receipts in the batch transaction. Production database URLs must omit TLS query options; verified TLS is configured by the application. Migration 1761667200002 validates existing rows and fails if they violate the strengthened constraints; inspect and resolve such rows before retrying. Health routes are always available. The authentication and account routes are available when `AUTH_ENABLED=true`.

See [Stage 1 review](../docs/plans/backend-sync/stage-1-review.md) for baseline results, contracts and unresolved decisions.

## Authentication operations

Email addresses are trimmed and lowercased without provider-specific rewriting. Passwords are 15–128 Unicode code points and at most 512 UTF-8 bytes; they are not trimmed. Credentials use Argon2id. A successful login replaces the pre-authentication session. Cookies are always Secure and host-only, so local browser testing needs HTTPS. The CSRF token is returned by `/api/v1/auth/csrf` and must be sent in `X-CSRF-Token` with the exact configured Origin and JSON content type for unsafe requests. Fetch a new token after login.

For local browser testing, start the Angular development server on `127.0.0.1:4200` and the test backend on `127.0.0.1:3000`. Set the backend `APP_ORIGIN` and `PUBLIC_APP_URL` to `https://localhost:4443`. From the repository root, run `TRACKER_PROXY_KEY=<local-key> TRACKER_PROXY_CERT=<local-cert> npm run proxy:local` with a locally trusted certificate for `localhost`. Open `https://localhost:4443`. The proxy accepts local HTTP upstreams only and routes `/api` to the backend. Do not commit certificates or keys. This development proxy does not provide WebSocket forwarding. The production sync prohibition remains in force.

Run `NODE_ENV=test DATABASE_URL=... npm run test:auth` against a dedicated PostgreSQL test database. The test creates and cleans synthetic accounts, runs a local SMTP sink, and exercises disabled reset, reset delivery and concurrent token consumption, HTTP cookies, and ownership. Before enabling SMTP in a later release, separately test delivery through the configured provider: point SMTP configuration at a test sink or provider, set `MAIL_TRANSPORT=smtp` and `AUTH_ENABLED=true`, request a reset, and confirm the message contains a link using `PUBLIC_APP_URL`. Open the link only in a trusted test client; tokens are placed in its URL fragment. No reset page is supplied in this stage. Production SMTP requires TLS and authentication. Delivery failures produce content-free logs and do not change the generic response.

Enabling authentication in any environment requires three distinct HMAC secrets of at least 32 bytes. Keep them stable across restarts and identical across instances; changing them invalidates existing CSRF tokens, cursors and rate-limit buckets. Account deletion and future sync transactions must acquire the user row before the account sync state row, then recheck the session while holding the relevant locks.
