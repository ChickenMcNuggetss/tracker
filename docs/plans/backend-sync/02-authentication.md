# Stage 2: Authentication and account ownership

**Outcome:** secure account/session endpoints ready for the sync API and Angular client.

**Depends on:** stage 1. **Next:** stage 4; Angular screens arrive in stage 5.

**Reference:** [full plan](/Users/karinaibragimova/Desktop/papka/tracker/backend-sync-implementation-plan.md), sections 5, 6.2, 9.1–9.2, 12 and 13.2.

**MVP scope update:** the [launch plan](../mvp-launch-status.md) takes precedence. Password reset and mail infrastructure are deferred by the owner. Keep the existing implementation for later use; do not require mail delivery to launch accounts. Export/restore of tracker data remains required.

## Tasks

- [x] Implement registration and sign-in with documented email normalization, Argon2id hashing, bounded password input and generic authentication failures. Duplicate registration returns the same generic response and never overwrites an account.
- [x] Implement opaque PostgreSQL-backed sessions. Store verifier hashes; use an HttpOnly, Secure, SameSite=Lax, host-only cookie. Enforce the planned idle/absolute expiry and renewable valid lease. No bearer credentials in localStorage or IndexedDB.
- [x] Add pre-auth/session CSRF handling and Origin validation. Replace pre-auth state on login; scope CORS to the configured origin if same-origin deployment is unavailable.
- [x] Implement current user, session renewal, sign-out, session listing and individual revocation. Associate an installation UUID with the authenticated account; never treat that UUID as authentication.
- [x] Implement password-reset request/confirmation, single-use hashed expiring tokens, mail delivery and atomic password update plus all-session revocation. Implemented for later use; excluded from the MVP user flow.
- [x] Allow production startup with `MAIL_TRANSPORT=disabled` and no SMTP credentials. Retain strict SMTP configuration validation when that transport is enabled. Return 404 from both reset endpoints while mail is disabled, before creating or consuming tokens. Reuse the transport setting rather than adding a second feature flag.
- [x] Implement account deletion with reauthentication, account-scoped cleanup and lock/recheck rules that will also apply to concurrent synchronization.
- [x] Add database-backed rate limits and content-free security logging. Every protected repository query must use the principal's user ID rather than a supplied owner field.
- [x] Add verification tokens/endpoints when mail readiness allows; otherwise retain the full plan's explicitly deferred email-verification phase. Social login remains outside v1.

## Endpoint scope

Under `/api/v1`: `/auth/csrf`, `/auth/register`, `/auth/login`, `/auth/me`, `/auth/session/renew`, `/auth/logout`, `/auth/sessions`, `/auth/sessions/:sessionId`, `/auth/password-reset/request`, `/auth/password-reset/confirm`, and `/account`. Methods and response/error rules are in section 9.1 of the full plan.

The reset endpoints remain implemented but must be unavailable in the mail-disabled MVP. Update the API documentation to describe this mode when implementing the guard.

## Likely files/modules

Proposed paths: `backend/src/auth/`, `backend/src/users/`, `backend/src/devices/`, `backend/src/mail/`, shared guards/error handling, database repositories and configuration.

## Verification and completion

- Unit tests cover hashing policy, token/lease expiry and generic error decisions.
- PostgreSQL/HTTP integration tests cover register/login, CSRF, renewal, logout, reset expiry/reuse, concurrent reset consumption, session revocation, rate limits and account deletion.
- User A cannot list/revoke user B's sessions or bypass ownership using body/path identifiers.
- Verify production configuration without SMTP, 404 for both disabled reset endpoints and absence of token writes/mail side effects. Existing reset integration coverage can remain as regression coverage for the enabled mode. Real provider delivery is a prerequisite for reintroducing reset, not for this MVP. Verify cookie attributes and keep credentials and reset links out of logs.

## Migration and rollback

Keep account functionality gated until Angular integration and tracker-data recovery are ready. Revoke sessions if rollback changes credential semantics. Never clear tracker data on expiry/logout. Email verification, password reset and mail provisioning are deferred.

Implementation remains gated by `AUTH_ENABLED=false` by default. Enable accounts only after the launch gate passes, including the mail-disabled behavior above. Configuration and isolated disabled-reset checks pass; the extended PostgreSQL/HTTP integration check remains to be run against a dedicated test database. See the backend README for current setup and test commands.
