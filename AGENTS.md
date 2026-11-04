IMPORTANT: never use rm, rmdir commands

You are an expert in TypeScript, Angular, and scalable web application development. You write functional, maintainable, performant, and accessible code following Angular and TypeScript best practices.

## TypeScript Best Practices

- Use strict type checking
- Prefer type inference when the type is obvious
- Avoid the `any` type; use `unknown` when type is uncertain

## Angular Best Practices

- Always use standalone components over NgModules
- Must NOT set `standalone: true` inside Angular decorators. It's the default in Angular v20+.
- Use signals for state management
- Implement lazy loading for feature routes
- Do NOT use the `@HostBinding` and `@HostListener` decorators. Put host bindings inside the `host` object of the `@Component` or `@Directive` decorator instead
- Use `NgOptimizedImage` for all static images.
  - `NgOptimizedImage` does not work for inline base64 images.

## Accessibility Requirements

- It MUST follow all WCAG AA minimums, including focus management, color contrast, and ARIA attributes.

### Components

- Keep components small and focused on a single responsibility
- Use `input()` and `output()` functions instead of decorators
- Use `computed()` for derived state
- Set `changeDetection: ChangeDetectionStrategy.OnPush` in `@Component` decorator
- Prefer inline templates for small components
- Prefer Reactive forms instead of Template-driven ones
- Do NOT use `ngClass`, use `class` bindings instead
- Do NOT use `ngStyle`, use `style` bindings instead
- When using external templates/styles, use paths relative to the component TS file.

## State Management

- Use signals for local component state
- Use `computed()` for derived state
- Keep state transformations pure and predictable
- Do NOT use `mutate` on signals, use `update` or `set` instead

## Templates

- Keep templates simple and avoid complex logic
- Use native control flow (`@if`, `@for`, `@switch`) instead of `*ngIf`, `*ngFor`, `*ngSwitch`
- Use the async pipe to handle observables
- Do not assume globals like (`new Date()`) are available.

## Services

- Design services around a single responsibility
- Use the `providedIn: 'root'` option for singleton services
- Use the `inject()` function instead of constructor injection

## Testing Approach
- If a test fails, do not try to fix it blindly.
- Read the logs, then ask the human developer for assistance.
- Update this file with the error details.

## Known Issues
- 2026-11-04 - Stage 4 PostgreSQL/HTTP regression: sandbox connection to `127.0.0.1:55432` failed with `connect EPERM`. Requested developer diagnostic context. The same test passed outside the sandbox against the isolated test database.
- 2026-11-02 - Stage 4 sync primitives: `npm run build && node test/sync-primitives.cjs` initially failed loading `push.dto` with `TypeError: Reflect.getMetadata is not a function` from class-transformer. The developer had no additional context. Adding the `reflect-metadata` initialization used by the existing backend tests fixed the standalone process; the cursor, hash and mutation decision checks then passed.
- 2026-11-02 - Stage 3 log-overlay focus spec: the new focus test initially failed in jsdom after `fixture.whenStable()`; the developer had no additional context. CDK's `InteractivityChecker.isVisible` requires layout geometry, which jsdom does not provide. Mocking visibility in this test made both specs pass; actual focus capture and restoration were also checked in a browser.
- 2026-11-01 - Stage 3 keyboard dialog check: after opening Edit log, Tab reached Close dialog; Shift+Tab moved focus to Edit Logs behind the still-open dialog. The developer confirmed this was not previously known. No code was changed.
- 2026-11-01 - Stage 3 manual offline translation check: after the first English production opening, stopping the local server and selecting Russian left English text visible while Russian was selected. Browser console: `@ngx-translate/http-loader: error loading translation for ru: me`. A new tab with the server available showed Russian. The developer was asked for diagnostic context; no code was changed.
- 2026-11-01 - Stage 3 narrow-screen accessibility check: at 375×812 the Chrome accessibility tree exposed the three bottom navigation links as URLs without accessible names. The developer confirmed the icon-only visual design; the mobile template removes text and has no link aria-label. Screen-reader validation remains needed; no code was changed.
- 2026-11-01 - Stage 3 recovery accessibility: axe-core on the production onboarding screen reported `landmark-one-main` and `region` (both moderate, one node each). `frame-tested` was incomplete in the iframe audit. The developer asked to skip the AXE audit; WCAG AA remains a requirement.
- 2026-10-31 - Stage 3 focused sync-storage specs: all four failed during service construction with `TypeError: db.on is not a function` in `StorageStatusService`; the mocked `tracker-db` did not expose Dexie event subscriptions. The human developer requested an event-capable test harness and notice coverage; the focused suite then passed.
- 2026-10-31 - Authentication SMTP integration: concurrent reset confirmations both returned HTTP 400 instead of one 204 and one 400. The local SMTP sink received a quoted-printable message, but the test extracted its token without decoding the encoded `=` in the link. The human developer had no additional context; a Nodemailer stream diagnostic confirmed the test parsing error. Decoding the message fixed the test, which then passed.
- [Date] - Issue with [Specific Module]: Previously, the agent failed to handle X. If this occurs, assume the issue is [Y].
- 2026-06-04 - Vitest / Dexie service specs: the test environment does not expose IndexedDB, so direct Dexie-backed service specs raise `MissingAPIError IndexedDB API missing`. Use a mocked `db`/`liveQuery` test harness for service coverage in this repo.
- 2026-10-17 - Sync reliability validation: `sync-storage.service.spec.ts` expected 25 mocked unresolved conflicts but the `toSignal(liveQuery(...))` value was still its empty initial value at assertion time. The same run had 50 passing tests.
- 2026-10-17 - App route validation: `app.spec.ts` still expects a `.quick-log-card`, but the current dashboard template does not render that selector; the suite also reported the known `MissingAPIError IndexedDB API missing` from this spec's real Dexie-backed services.
- 2026-10-17 - Angular production build: `ng build` and `ng build --verbose` exit with code 134 immediately after `Building...` and emit no diagnostics under Node v24.17.0; `tsc --noEmit -p tsconfig.app.json` succeeds.
- 2026-10-17 - Full Vitest suite after sync work: 62 tests passed and 15 unrelated tests failed. Calendar, log-overlay, and home-card specs lack a `TranslateService` provider; select/select-option specs have stale setup for required signal inputs/projected options; day-details sets obsolete `dateLabel` instead of `dateKey`; cycle-prediction expects cycle/period lengths that the current service does not pass to `PredictionEngine`. The focused 52-test sync/app/profile suite passes.
- 2026-10-28 - Stage 1 untouched frontend baseline: `tsc --noEmit -p tsconfig.app.json` passes; `npm run build` exits 134 immediately after `Building...` without diagnostics; `npm run test:run` has 74 passing and 13 failing tests. Failures are stale `select`/`select-option` setup, obsolete day-details `dateLabel`, and missing `TranslateService` in calendar, log-overlay, and home-card specs. The human developer had no additional context and asked to record these as baseline.
- 2026-10-28 - Stage 1 PostgreSQL integration check initially could not start `tsx` inside the sandbox (`EPERM` on its IPC pipe). Outside the sandbox, the first migration failed with SQLSTATE 42601 at `tracker_valid_symptoms(values text[])` because `values` is reserved. The human developer approved renaming the parameter and rerunning.
- 2026-10-28 - The next Stage 1 PostgreSQL integration run applied the migration but failed at revision allocation (`undefined !== '1'`): `RETURNING current_revision::text` lacked an output alias, so the repository did not receive a `current_revision` property. The human developer approved adding `AS current_revision` and rerunning.
- 2026-10-28 - Adding the alias alone did not fix revision allocation. TypeORM PostgreSQL returns UPDATE query results as `[rows, rowCount]`, while `ScopedRepositories.allocateRevision()` interpreted the tuple as rows. The human developer approved unwrapping the driver result; the PostgreSQL integration check then passed.
