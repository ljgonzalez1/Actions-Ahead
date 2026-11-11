# Build 19: Security, DOCX, AI-workflow, UI, calendar, and search regression expansion

This package builds on **build 18**, preserving the existing source, tests, and coverage floors. It does not claim that unimplemented browser or physical-infrastructure scenarios pass.

## Executable tests added

| Suite | New cases | What is executed |
|---|---:|---|
| `api/test/security-matrix-extended.test.ts` | 12 | Actual Fastify API using the PGlite-backed integration harness: forged host, cookie CSRF, CORS, signed expired JWT, stale `token_version`, cross-user notes/files, idempotency-key body mismatch, revoked/expired shares, public secrets, hostile YAML preview preserving revision |
| `api/test/docs-large-scope-extended.test.ts` | 9 | Actual DOCX ZIP and Word XML: sections, user request of **100,000 Unicode code points**, Unicode whitespace, IDs in complete base YAML, C.1/C.2, hostile Part C markers in plan data, XML escaping, English/schema/splitting instructions, example through the real YAML parser |
| `api/test/docs-http-request-limits.test.ts` | 4 | Actual HTTP DOCX response and persisted assistant drafts at 100,000 characters, rejection at 100,001; no silent server-side truncation |
| `api/test/kanban-transitions-extended.test.ts` | 4 | Actual API intent transactions: Todo/Doing/Done reversibility, unmet requirements, version conflicts between two clients, future start not prematurely checked |
| `web/test/group-editor-expanded.test.ts` | 7 | Nested hierarchy depths, collapse, UID stability, containment cycles, placement choices, atomic editor operations and draft validity |
| `web/test/kanban-semantics-expanded.test.ts` | 12 | Actual engine status classification, saved view filters/page bounds, per-account/plan/tab view isolation, thousands of cards |
| `web/test/calendar-editor-range-expanded.test.ts` | 14 | Actual date editor parser/serializer, exact calendar slot validation, all-day semantics, leap days, December-to-January grid, local week start, relative-text preservation |
| `web/test/search-expanded.test.ts` | 15 | Actual search implementation: case/diacritic insensitivity, title/description/tags/line/tab/attachment fields, combined filtering, changed-name reindex, 5,100 entries, caller-scoped data, result cap |
| `scripts/test-qa-infrastructure-native.mjs` | 1 | Runtime launcher is used by four native test families and excludes the flag removed from Node 26 |

**Total newly authored assertions represented as distinct test cases:** 78. These counts refer to test cases in source, not to test executions in a live Docker environment.

## Application and QA changes

- `scripts/native-test-runner.mjs`, `package.json`: Node 22/24 retains the required experimental TypeScript transformation; Node 26 does **not** receive the unsupported `--experimental-transform-types` flag. The four affected native regression suites now share the same launcher.
- `web/src/main.tsx` / `web/src/app/session.ts`: PWA registration begins before locale, session and API bootstrap; no longer gated on successful authentication. The app still checks actual service-worker registration.
- `qa/browser-e2e.mjs`: if registration fails, the real Chromium run prints the HTTP response from `/sw.js`, existing registrations, origin trust status and URL. It still **fails**, rather than treating a missing worker as a pass.
- `api/src/services/docs.ts`, `api/src/services/assistantDrafts.ts`, `web/src/views/dialogs/AssistantDialog.tsx`: raise the assistant request maximum from 20,000 to **100,000 code points at the API**; structure edits remain limited to 10,000; no plan YAML limit or node limit has been relaxed.
- `web/src/views/panel/searchIndex.ts` and `StepsSection.tsx`: searchable step descriptions, IDs, tags, line/tab names and owner attachment names (including line attachments), constrained to visible account/tab candidates. This is a synchronous local index that refreshes with plan and attachment state, not a cross-user server search.

## Coverage by requested section: precise limits

### 10.3 Security

New API tests cover host, CSRF, credentialed CORS policy, expired/stale JWT, notes/files isolation, share expiration/revocation, replay mismatch, public config, YAML import failure atomicity. Existing tests also cover HTML/Markdown sanitization, app tokens, account freeze, and adversarial YAML. **Still needed:** explicit revoked API-token lifecycle under concurrent use, device UUID spoofing with replay, script execution in an actual browser, DOCX instructions tested against an actual model consuming the document, and secrets scanning of production logs.

### 11.1 DOCX

The actual generator, ZIP payload and importable examples are tested. The HTTP generator and draft persistence now accept a 100,000-codepoint request, and 100,001 must fail. **Still needed:** independent Word/LibreOffice opening compatibility, browser upload of the resulting Word content, and peak-memory/timeout tests under production-sized full plans. The browser `maxlength` attribute measures UTF-16 code units, which may count some emoji as two; the API count is by Unicode code point.

### 11.2 Prompt injection and authorized scope

Tests prove that fake headings and malicious text are embedded as **untrusted data** in Part D and do not modify server plan state on their own; XML injection cannot create Word markup. These assertions do **not** prove that a third-party LLM will obey the scope restrictions. A separate, adversarial LLM-in-the-loop evaluation with deliberately malicious YAML comments, multilingual/obfuscated instructions, UID theft and signed diff revision checks remains necessary. Existing API preview/apply version checks should be exercised as part of that end-to-end flow.

### 11.3 Visual import

Existing components implement confirmation on closing and an error panel with file names; tests here do **not** assert Escape/outside/navigation dismissal, scroll to last change, retained selection after failure, focus on an error, nor true browser retries. These are **pending Selenium/Chromium E2E** tests, not considered implemented or passing just because the UI contains corresponding JSX.

### 12.1 Menus/diagram

The new suites test the hierarchy/edit-operation layer but **do not** exercise real right-click targets, keyboard `Shift+F10`, touch gestures, viewport containment, between-nodes graph insertion, or focus restoration. These remain **pending browser E2E** tests.

### 12.2 Kanban

The new API test exercises real state transitions (and stale revisions), while local tests exercise state classification and view persistence bounds. **Still needed:** Selenium drag/drop, keyboard select, rejection animation/state restoration, responsiveness and mobile persistence across actual navigation. The list can display thousands of tasks through paged rendering rather than an enforced WIP limit.

### 12.3 Groups and editors

Tests cover a three-level group path, collapsed descendants, retained UIDs, cycles, atomic create operations and invalid drafts in the shared editor model. Existing suites test mode switching per device. **Still needed:** browser parity between guided/advanced editors, opening a hidden descendant and moving across tabs with focus/scroll preserved.

### 12.4 Date and range

Tests cover date-only and local time serialization, relative and unfinished strings, exact calendar slots, leap days and year crossing. The 17:30 ±1h demonstration is **arithmetic**, not evidence that a two-way slider UI is wired. Slider/field synchronization, DST transitions in the browser and cancel/restore workflows remain pending.

### 13.1 Calendar

Tests exercise actual month/week calculations and day/hour slot extraction. E2E right-click menus, year navigation with state persistence, compact/complete modes, decision convergence, recurring range drag/drop, true offline future-month display and return-to-scrolled-node behaviors remain pending.

### 13.2 Search

The implemented local search indexes fields on the currently authorized client plan, and tests cover 5,100 source entries. It does not implement a server-side full-text index, cross-plan search, or asynchronous query protocol. A browser test should verify that tapping a result expands the closed hierarchy, navigates to the correct tab, and focuses the matching node. Those behaviors are not validated by the local search helper.

## Verification in this environment

- **133/133** native/backup assertions passed: acceptance, SMTP, metrics, avatars, domain, groups, editor and backup (including the new Node compatibility test).
- **455** TypeScript and TSX files parsed with **0 syntax diagnostics**.
- `scripts/check-doc-links.mjs` and `scripts/check-env-example.mjs` passed.
- **Not run here:** semantic TypeScript checking, Vitest (including the newly authored suites), coverage calculation, Docker QA, Selenium or final image gates. npm offline dependency resolution failed on unavailable cached packages; this environment has no Docker daemon. Passing syntax parsing is **not** equivalent to successful typecheck.

## Re-run on the target host

From `App/` in a disposable QA/development environment (do not point tests to production services):

```sh
npm ci --no-fund --ignore-scripts
npm run typecheck
npm test
npm run coverage
npm run qa:coverage:evidence
npm run qa:docker
npm run qa:prove-build-gates
npm run build
npm run qa:smoke:final
```

The previous logs' failures were the browser service worker not registered (after real PostgreSQL/S3 QA passed) and the unsupported Node 26 TypeScript flag inside final image quality gates. Both code paths changed in this build, but **Docker verification is pending**.
