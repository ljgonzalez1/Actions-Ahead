# Action Plan v8 verification

Candidate `v0.8.0-alpha.9+build.2`. The [acceptance matrix](V8_ACCEPTANCE.md) tracks the 196 AP2 requirements. The package uses the v8 YAML format and Docker Compose deployment. It includes a sample-only `.env` with mode `0600`.

## Results in this environment

| Check | Result |
| --- | --- |
| Workspace test files | 72 Vitest files across five workspaces, up from 58 in the project baseline. v7 had 44. |
| Shared configuration, engine and locales | 259 cases passed in Node 24.22.1 with the project's YAML parser version. |
| Client controllers and API helper cases | 97 cases passed in the local Node runner. These include IndexedDB and database-catalog fixtures. |
| HAProxy and Nginx path configuration | 29 cases passed in Node's test runner. |
| Source coverage from the shared-package run | 94.82% lines, 83.11% branches and 93.40% functions across loaded configuration, engine and localization source and catalogues. |
| Documentation and environment | Required Markdown files and local references checked. The two environment templates have 90 unique assignments and cover 81 literal readers. |
| Syntax and archive | TypeScript and TSX parsing, shell syntax, Compose and workflow YAML parsing, whitespace checks and ZIP validation. |

The local runner uses Node's test API and a matcher adapter for the test sources. Coverage is scoped to the loaded source files in the three shared workspaces. The [Vitest coverage configuration](qa/README.md) includes five workspaces and writes summaries plus line and branch locations.

## Corrections and regressions

| Area | Candidate behavior |
| --- | --- |
| Type contract and locales | The assistant draft type imports its offline anchor write contract. Offline translations are tested at the leaf level. The user-facing catalogues are es-CL, en-GB and pt-BR, with en-GB as fallback. [Locale tests](shared/i18n/test/v8.test.ts) |
| YAML import | A one-file import keeps the normal loader's diagnostics. Multipart diagnostics retain file, line and column. Impossible civil dates are rejected, and stored completion seconds and offsets are preserved. [Parts](shared/core/test/parts.test.ts) · [Dates](shared/core/test/dates.test.ts) |
| Scheduled gates | Automatic group and timer completion dates are available before checking affected targets. Tests cover derived aliases, long chains, cycles, cancellation and the inclusive start and exclusive end. [Gate tests](shared/core/test/gates.test.ts) |
| Shared amounts | Repeated steps preserve blocked availability when a required amount source falls outside the shared tabs. [Shared fields](shared/core/test/share-fields.test.ts) |
| Reminders | All-day notifications retain the event's civil date when delivery is on another UTC day. [Scheduler tests](shared/core/test/gates.test.ts) |
| PostgreSQL backup | Verification compares the full migrated schema. Preview cache rows are excluded from the copy. Restore validates a separate candidate and keeps the primary return point even when a newer primary reference is missing in S3. [Catalogue cases](api/test/backup-schema.test.ts) · [Two-cluster test](qa/check-backup.sh) |
| Proxy timeouts | Both proxies use the extended allowance for uploads, file reads, DOCX, registration, avatars and SMTP verification. [Route test](qa/edge-timeouts.test.mjs) · [Delayed response test](qa/check-edge.mjs) |
| Offline progress and drafts | The acknowledged command and confirmed snapshot are stored atomically. Intervening server changes open review for the remaining queue. A response from an earlier login cannot replace the current draft. [Offline store](web/test/offline-store.test.ts) · [Drafts](web/test/assistant-drafts.test.ts) |
| Navigation and creation | Search opens authorised results on the appropriate tab. The diagram supports per-device lane ordering and folded groups. Guided and advanced creation share the full editor, with confirmation when leaving that editor with unsaved changes. [Navigation cases](web/test/navigation-v8.test.ts) |

The archive retains the original workspace package version `8.0.0` and schema format `8`. The ZIP filename identifies the prerelease build.

## Checks still to run with the pinned dependencies

| Check | Environment result or remaining evidence |
| --- | --- |
| `npm ci` | Registry returned HTTP 403 for `yaml-2.9.1.tgz`. |
| `npm run typecheck`, Vitest and five-workspace coverage | The failed install left `tsc` and Vitest unavailable. Compile the exact lockfile and inspect the complete branch report. |
| `npm audit` | Registry returned HTTP 403 for the advisory request. A dependency-security result is pending. |
| Both Docker builds and the deliberate failure gate | Docker was unavailable. The unit and integration gates remain required for both images. |
| PostgreSQL, S3, SMTP and ingress | Run the HTTP suite, the two-cluster test, SMTP verification and delayed responses through the built gateway and HAProxy. Check recovery on interruption, missing or corrupt objects, token races and failover on separate hosts. |
| Browsers and installed PWA | Chromium could not open its local process socket. Run desktop and touch profiles, then check Safari installation, launcher themes, native notifications, permission changes and offline eviction on physical devices. |
| Scale | Run 64 MiB YAML and 128 MiB gateway boundaries, the 1,048,576-node expansion, dense graphs, mobile render timings and the same-device v7 comparison. |
| Destination | CTID 15171, production TLS, DNS, data stores and ingress require staging and operational acceptance. |

Database restore checks object ownership, existence and available size metadata. Byte-level detection of same-size corruption and external S3 retention remain separate controls. The [QA guide](qa/README.md) gives the reproducible commands. The [deployment guide](deploy/README.md) covers isolated Compose deployments, redundant ingress and database recovery.
