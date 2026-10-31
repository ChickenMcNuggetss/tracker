# Stage 2: Authentication and account ownership

**Outcome:** secure account/session endpoints ready for the sync API and Angular client.

**Depends on:** stage 1. **Next:** stage 4; Angular screens arrive in stage 5.

**Reference:** [full plan](/Users/karinaibragimova/Desktop/papka/tracker/backend-sync-implementation-plan.md), sections 5, 6.2, 9.1–9.2, 12 and 13.2.

## Tasks

- [x] Implement registration and sign-in with documented email normalization, Argon2id hashing, bounded password input and generic authentication failures. Duplicate registration returns the same generic response and never overwrites an account.
- [x] Implement opaque PostgreSQL-backed sessions. Store verifier hashes; use an HttpOnly, Secure, SameSite=Lax, host-only cookie. Enforce the planned idle/absolute expiry and renewable valid lease. No bearer credentials in localStorage or IndexedDB.
- [x] Add pre-auth/session CSRF handling and Origin validation. Replace pre-auth state on login; scope CORS to the configured origin if same-origin deployment is unavailable.
- [x] Implement current user, session renewal, sign-out, session listing and individual revocation. Associate an installation UUID with the authenticated account; never treat that UUID as authentication.
- [x] Implement password-reset request/confirmation, single-use hashed expiring tokens, mail delivery and atomic password update plus all-session revocation. Delivery is a production dependency.
- [x] Implement account deletion with reauthentication, account-scoped cleanup and lock/recheck rules that will also apply to concurrent synchronization.
- [x] Add database-backed rate limits and content-free security logging. Every protected repository query must use the principal's user ID rather than a supplied owner field.
- [x] Add verification tokens/endpoints when mail readiness allows; otherwise retain the full plan's explicitly deferred email-verification phase. Social login remains outside v1.

## Endpoint scope

Under `/api/v1`: `/auth/csrf`, `/auth/register`, `/auth/login`, `/auth/me`, `/auth/session/renew`, `/auth/logout`, `/auth/sessions`, `/auth/sessions/:sessionId`, `/auth/password-reset/request`, `/auth/password-reset/confirm`, and `/account`. Methods and response/error rules are in section 9.1 of the full plan.

## Likely files/modules

Proposed paths: `backend/src/auth/`, `backend/src/users/`, `backend/src/devices/`, `backend/src/mail/`, shared guards/error handling, database repositories and configuration.

## Verification and completion

- Unit tests cover hashing policy, token/lease expiry and generic error decisions.
- PostgreSQL/HTTP integration tests cover register/login, CSRF, renewal, logout, reset expiry/reuse, concurrent reset consumption, session revocation, rate limits and account deletion.
- User A cannot list/revoke user B's sessions or bypass ownership using body/path identifiers.
- Manually verify reset delivery through the configured test mail sink/provider and cookie attributes. Keep credentials and reset links out of logs.

## Migration and rollback

Keep account functionality gated until Angular integration and recovery are ready. Revoke sessions if rollback changes credential semantics. Never clear tracker data on expiry/logout. Email verification may be deferred; working password reset may not be omitted from production launch.

Implementation remains gated by `AUTH_ENABLED=false` by default. Email verification is deferred; SMTP delivery must be verified with the deployment mail sink or provider before enabling accounts. See the backend README for setup and test commands.
