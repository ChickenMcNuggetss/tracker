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
- 2027-01-02 - Rhythm calendar at 320 px with text at 200% scrolled horizontally. Chrome measured the selected day’s details heading and its container extending to 362 px because the dial and title did not fit in the row. The developer confirmed that 200% is sufficient for the check. The dial now fits the available width and the heading can wrap.
- 2027-01-02 - Rhythm week header Chrome fixture read “January 2” immediately after tapping 30 December without waiting for Angular to render. Developer context requested. The fixture now waits for the heading button’s accessible date before checking the label and the unchanged week. The same wait is needed after selecting Today in the dialog because native focus restoration can occur before Angular renders the new week. The reflow check also waits for the opened dialog’s month buttons before counting them.
- 2027-01-02 - Rhythm legacy forecast Chrome fixture: after startup rebuilt the cache with three period starts, the assertion that the result differed from 29 December failed. Cyclia returns 29 December for the seeded October, November, and December ranges, so the stale fixture date matched the actual result. Developer context requested. The fixture now seeds 31 December 2099 and compares the rebuilt date with the original calculation. An async wait in the next run returned before the IndexedDB read completed, so the fixture now polls the stored record until the rebuilt inputs are present.
- 2027-01-02 - Rhythm onboarding review in isolated Chrome: after clicking a saved day in profile history, immediately checking for the reset button and selecting another range, Playwright timed out after 5000 ms on disabled “Save periods”. The developer had no additional context. Waiting for Angular to render each month and selection fixed the fixture timing and confirmed 15 saved days across three periods. A separate UI issue remains: clicking a saved day sets it as the first boundary, so all end dates are rejected until the user resets the start.
- 2027-01-02 - Rhythm first-run Chrome acceptance: after selecting only the first date of an empty history, the Skip button remained visible but disabled. The onboarding plan requires hiding Skip until the start is cleared. The browser accessibility tree confirmed the selected start, Clear start date action, and disabled Skip. The developer confirmed that Skip should be hidden. The button now disappears until the start is cleared; a focused test and a repeat Chrome check passed.
- 2026-12-29 - Rhythm HTTPS fixture: the certificate-verified login and sync/state returned 200, but sync/pull returned 426. The fixture omitted the protocol and schema version headers required by the API. Developer context requested.
- 2026-12-29 - Rhythm local auth integration: test:auth exited with Dedicated test DATABASE_URL required. The command supplied the dedicated database URL but omitted NODE_ENV=test, which the fixture requires. Developer context requested.
- 2026-12-29 - The period retry regression test wrote the correct original date, but failed because the computed failedDay returned undefined after success. The previous signal contract was string | null. The developer confirmed the previous contract. With the null fallback restored, all 333 tests passed.
- 2026-12-29 - Rhythm browser keyboard check crossed December to January and opened the focused journal. The immediate assertion after activating the date fallback reported “Date fallback not focused”. The developer reported no additional context. Waiting for afterNextRender confirmed that focus reaches the fallback and returns to the date heading after selection.
- 2026-12-28 - Rhythm calendar test: all 329 tests passed, but Vitest exited 1 due to an unhandled TypeError in TranslatePipe.transform ("this.translateService.translate is not a function"). Waiting for period history in the predicted-range test also rendered the calendar with a partial TranslateService mock. The developer requested extending the mock. Adding translate() returning a signal resolved the error. The final suite passed all 331 tests.
- 2026-12-28 - Rhythm mobile production check at 402 px: after onboarding and saving a period and journal entry, Playwright timed out clicking .theme-button. Chrome identified app-date-heading h1 as intercepting pointer events over the absolutely positioned button. The developer had no additional context. Giving the mobile theme button its own stacking order fixed the issue. Both themes were then exercised successfully.
- 2026-12-27 - Rhythm stage 1 test fixture update: all 315 tests passed, but Vitest exited 1 due to three unhandled rejections in app.spec.ts. Bootstrap, import and conflict panels read the missing mocked db.accountBinding.get; the mock liveQuery does not forward rejected promises to its subscriber. The developer had no additional context. The app fixture was extended with the referenced empty tables and the mock now forwards rejections; the full suite passed (317 tests).
- 2026-12-27 - Rhythm stage 1 checks: focused suite: 32 passed, 9 failed (missing TranslateService in calendar and home-card fixtures, obsolete day-details dateLabel input, and cycle-settings mock lacking db.on). Full suite: 295 passed, 20 failed and one unhandled rejection; additional app shell tests also failed with db.on is not a function, and select fixtures failed. Production build exited 134 after Building without diagnostics. The developer had no additional context. Outside the sandbox the production build passed, with initial bundle and calendar/log-overlay style budget warnings.
- 2026-12-20 - Stage 5 ordinary-conflict browser fixture: a second installation on another port of the same 127.0.0.1 host reached auth/me 200, CSRF 200 and login 403 during setup. Cookies are host-scoped rather than port-scoped, so the first installation's authenticated cookie was shared despite separate IndexedDB origins. The developer had no additional context. Using a different browser profile supplied separate cookies and IndexedDB; two successive conflict choices then passed against real Nest and PostgreSQL.
- 2026-12-20 - Stage 5 acceptance, offline edit: after a successful two-item import, stopping the isolated Nest API, changing cycle length from 32 to 34 and reloading the browser, the local value remained 34. After restarting Nest, signing back into the same synthetic account showed “The request failed. Check your details and connection, then try again.” The developer had no additional context. Temporary proxy status logging showed CSRF 200 and login 403; the still-valid server cookie was authenticated while the application had cleared its in-memory session. A 403 login now checks the existing session and installation, restores only a verified session and explicitly tells the user the entered credentials were not checked. On the rebuilt application with real IndexedDB, Nest and PostgreSQL, the revised flow restored the original account and sent a retained offline edit. The English and Russian status messages were observed; 243 focused tests passed.
- 2026-12-19 - Stage 5 real stale-backup exclusion fixture: the browser harness failed during setup with `ACCOUNT_API_400` on its first `/sync/push`; the Nest log reports push failure. The temporary seed batch included a create and delete for the same period-day entity. `PushEnvelopeDto` rejects duplicate `kind:entityId` values within one batch. The HTTP response body was not captured. The developer requested sending creation and deletion in separate requests; with that correction the real IndexedDB/Nest/PostgreSQL exclusion check passed after page reload.
- 2026-12-19 - Stage 5 isolated browser reload/rollback check: the temporary harness failed before registration with `MISSING_BINDING`. It invoked `AccountService.logout()` on a fresh browser origin before creating `accountBinding`; the service explicitly requires that record. The developer requested starting the clean-origin scenario with registration and login. With that fixture correction, the real IndexedDB/Nest/PostgreSQL check passed, including injected transaction rollback and page reload after a simulated lost response.
- 2026-12-19 - Stage 5 isolated browser recovery check: the temporary mismatch fixture returned HTTP 500 after the real Nest API had applied the first import item; the browser reported `isolated mismatch fixture failed`. The isolated database showed the import at 1/1 processed and `running`. The fixture attempted to update the registered `manifest_hash`; migration `1761667200001-ImmutableImportAndReceipts` installs an `imports_immutable_identity` trigger that rejects changes to that field with SQLSTATE 23514. The exact HTTP 500 response body was not captured. The developer had no additional context and requested continuation. Registering the deliberately mismatched hash initially, without changing the registered identity or disabling triggers, allowed the isolated recovery check to pass.
- 2026-12-13 - Conflict resolution focused tests: 2 of 12 tests failed with `Body is unusable: Body has already been read` when the test reused one mocked `Response` for a second request; 10 passed. A review rerun confirmed the same failures. The developer confirmed the cause, had no further context, and requested a fresh `Response` for each request; the mock was updated and the focused suites passed.
- 2026-12-09 - Account and calendar review regression: `account-validation-view.spec.ts` expected the invalid-email text after `setValue`, but the fixture still showed the required-email text. `calendar.spec.ts` found three ovulation cells but did not find the selected-day pill. The same run passed 66 tests. The developer had no additional context. Correcting the calendar selector fixed that test; after marking the OnPush view for checking, the email test still reported the required-email text. The developer again had no additional context. Exercising the real input event instead of only setting the form control fixed the test; the focused suite passed.
- 2026-11-09 - Stage 5 real-tab peer barrier check: the isolated test server failed to bind `127.0.0.1:47813` in the sandbox with `listen EPERM`. The developer had no additional context. The isolated server ran outside the sandbox; a two-tab browser check passed.
- 2026-11-09 - Stage 5 peer barrier: `peer-sync.service.spec.ts` failed in the open-event test with `TypeError: Cannot read properties of undefined (reading 'connect')` after the new asynchronous peer-start checks. The other 23 tests in that run passed. The developer had no additional context. Waiting for the peer mock to be created fixed the timing-sensitive test.
- 2026-11-07 - Stage 5 import snapshot: `import-snapshot.service.spec.ts` failed with `TypeError: Value is not JSON` while rechecking the saved manifest. The rollback test passed. Requested developer context. A Node `vm` diagnostic showed that the mock's Node `structuredClone` creates objects outside the jsdom realm; normalizing the test values to the test realm fixed the hash check.
- 2026-11-06 - Stage 5 account deletion regression: `profile.spec.ts` reported 3 failures with `NG0201: No provider found for ActivatedRoute` from the existing `RouterLink`. The account service spec passed. The developer had no router setup preference. Providing a test router and account service double fixed the profile harness; both focused test files passed.
- 2026-11-04 - Stage 5 P2P disconnect checks: `peer-sync.service.spec.ts` reported 8 failures. The tests constructed the real `AccountBindingService` without IndexedDB in jsdom, producing `MissingAPIError IndexedDB API missing` and a missing peer instance. The developer had no additional context. Providing a binding-service test double fixed the harness; both P2P test files then passed, including the new drain check.
- 2026-11-04 - Stage 5 frontend typecheck: importing `backend/openapi/api-types.ts` directly failed with TS6059 because `tsconfig.app.json` sets `rootDir` to `src`. The developer had no additional context. A declaration copy under `src` allows typecheck to pass; it must be refreshed after OpenAPI generation.
- 2026-11-04 - Stage 5 frontend production build: `npm run build` exited 134 after `Building...` inside the sandbox. Outside the sandbox it could not retrieve Google Fonts during font inlining. The developer had no additional context. Disabling font inlining while retaining code and style optimization allowed the production build to pass outside the sandbox. Google Fonts still require a network connection at runtime. `tsc --noEmit -p tsconfig.app.json` and `ngc --noEmit -p tsconfig.app.json` passed.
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

- 2026-12-29 - Netlify deploy 6b33fbd05839a336a2a28529: Chrome reported EXISTING_CLIENTS_ONLY after an index.html hash mismatch and offline reload failed with net::ERR_HTTP_RESPONSE_CODE_FAILURE. The hosted HTML includes a Netlify comment and HUD script. The developer had no further context. Accounting for the two Netlify insertions in the release manifest restored NORMAL status and offline reload in Chrome on deploy 6b33fc889b4c673f8e17c8a4.
- 2026-12-29 - Rhythm date picker Chrome check: after editing the year and pressing Enter, focus returned to the date heading before a day was chosen. The handler focused a day button during keydown without preventing the default Enter action. The developer confirmed that the picker should stay open. Preventing the default action and focusing the day after rendering worked at 320, 402 and 1360 px in Chrome. All 335 tests passed.

- 2026-12-29 - Ovulation forecast Chrome fixture timed out selecting 8 December while the picker still displayed November after the first synthetic entry. Developer context requested. The fixture now switches to December before selecting the second date.
