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

Migrations are controlled with `npm run migration:show` and `npm run migration:run`. Schema synchronization and automatic migration execution are disabled. The migrations have no destructive down path. Readiness requires all migrations registered by the application to have been applied. Deploy a migration before code that uses its tables, and roll back application code without dropping account data.

`npm run contracts:generate` writes `openapi/openapi.json` and `openapi/api-types.ts`. The schemas include the v1 sync envelope and payloads for subsequent endpoint implementations. `PushEnvelopeDto` validates envelope structure, receipt identity, UUIDs, revisions and per-mutation size. The future push handler must call `validateMutationPayload` for each structurally valid item and persist semantic failures as rejected receipts in the batch transaction. Production database URLs must omit TLS query options; verified TLS is configured by the application. Migration 1761667200002 validates existing rows and fails if they violate the strengthened constraints; inspect and resolve such rows before retrying. Health routes are always available. The authentication and account routes are available when `AUTH_ENABLED=true`.

See [Stage 1 review](../docs/plans/backend-sync/stage-1-review.md) for baseline results, contracts and unresolved decisions.

## Authentication operations

Email addresses are trimmed and lowercased without provider-specific rewriting. Passwords are 15–128 Unicode code points and at most 512 UTF-8 bytes; they are not trimmed. Credentials use Argon2id. A successful login replaces the pre-authentication session. Cookies are always Secure and host-only, so local browser testing needs HTTPS. The CSRF token is returned by `/api/v1/auth/csrf` and must be sent in `X-CSRF-Token` with the exact configured Origin and JSON content type for unsafe requests. Fetch a new token after login.

Run `NODE_ENV=test DATABASE_URL=... npm run test:auth` against a dedicated PostgreSQL test database. The test creates and cleans synthetic accounts, runs a local SMTP sink, and exercises disabled reset, reset delivery and concurrent token consumption, HTTP cookies, and ownership. Before enabling SMTP in a later release, separately test delivery through the configured provider: point SMTP configuration at a test sink or provider, set `MAIL_TRANSPORT=smtp` and `AUTH_ENABLED=true`, request a reset, and confirm the message contains a link using `PUBLIC_APP_URL`. Open the link only in a trusted test client; tokens are placed in its URL fragment. No reset page is supplied in this stage. Production SMTP requires TLS and authentication. Delivery failures produce content-free logs and do not change the generic response.

Enabling authentication in any environment requires three distinct HMAC secrets of at least 32 bytes. Keep them stable across restarts and identical across instances; changing them invalidates existing CSRF tokens, cursors and rate-limit buckets. Account deletion and future sync transactions must acquire the user row before the account sync state row, then recheck the session while holding the relevant locks.
