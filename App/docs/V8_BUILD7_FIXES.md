# v0.8.0-alpha.8 — build.7 regression repairs

This release contains **repairs**, not a new feature milestone. It is based on the complete avatar build.6 and preserves all earlier functionality.

## TypeScript errors addressed

- `web/src/lib/groupHierarchy.ts`: removed unused `GroupDoc` type import (TS6196).
- `web/src/views/editor/GroupManager.tsx`: removed unused `PlanDocument` type import (TS6196).
- `web/src/views/editor/ChecklistEditor.tsx`: removed unused imports and restored `INDENT_PX` / `ROW_FALLBACK_PX` as local visual constants (TS6133, TS2304).
- `web/src/views/editor/checklistModel.ts`: removed unused UI geometry constants from the pure model (TS6133).
- `web/src/views/editor/StepEditor.tsx`: perform `pickFiles()` before the React state updater, and restore the `reqToDoc` import (TS1308, TS2304).
- `web/test/editor-draft.test.ts`: use the canonical `dateFromDoc()` to generate complete `DateValue` test data (TS2740).
- `api/src/services/accounts.ts`: use the existing `user-not-found` API error code (TS2345).
- `api/test/avatars.test.ts`: ensure request headers are `Record<string, string>` without implicitly optional `undefined` values (TS2345).

## Failed tests addressed

- `api/test/quantitative-progress.test.ts`: the four tests shared an import fixture with an implicit quota period. The engine previously compared the UTC offsets on its *synthetic* 1970–9999 all-time period against the chosen IANA zone, causing an HTTP 422 before test assertions. The engine now applies offset-consistency checks **only** to user-supplied periods. It still validates period boundaries, IANA zones, duplicate opportunities and explicit offsets.
- `scripts/test-editor-mode-native.mjs` and `scripts/test-editor-draft-native.mjs`: replaced the `typescript` runtime/compiler API assumption (`ts.ModuleKind`) with `node:module`'s `stripTypeScriptTypes`. This removes the accidental dependency on a TypeScript compiler API that is unavailable with the installed TypeScript 7 package. The native scripts require Node with `stripTypeScriptTypes` support (the project's tested Node 22.16.0 and the reported Node 24.22.2 support it).

## New regression checks

- Native metrics: quota with implicit all-time period in `America/Santiago` is accepted, while an explicit wrong offset is rejected.
- Vitest metrics: exercises the same implicit-period contract and records an opportunity result.

## Executed locally (Node 22.16.0)

| Command | Outcome |
| --- | --- |
| `npm run test:avatar:runtime` | 7 passed |
| `npm run test:metrics:runtime` | 8 passed |
| `npm run test:groups:runtime` | 19 passed |
| `npm run test:editor:runtime` | 28 passed |
| `npm run test:backup` | 5 passed |
| `npm run check:docs` | passed |
| TypeScript parser over application `api`, `web`, `shared` | 413 TS/TSX files, no parse diagnostics |
| TypeScript standalone check of `shared/core/src/metrics.ts` | passed with global TypeScript 5.8.3 |

**Limitations:** The project dependency installation could not finish in this environment (npm registry unavailable and a lockfile dependency absent from offline cache). The complete `npm run typecheck`, `npm test` (including API/Vitest), `npm run build`, coverage and Docker integration tests have **not** been verified here. No claim of full CI success is made. The first API integration run after installation should prioritize `api/test/quantitative-progress.test.ts` and `api/test/avatars.test.ts`.

## Validation on a fully provisioned machine

Run from `Action-Plan/App`:

```sh
npm ci
npm run typecheck
npm test
npm run build
npm run coverage
```

Do not use `npm ci --ignore-scripts` for a production build without confirming that all dependencies requiring install steps have their required binaries available.
