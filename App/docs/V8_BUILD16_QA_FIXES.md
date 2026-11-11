# Build.16 — Offline cleanup and disposable PostgreSQL QA fixes

This patch is based on build.15 and targets the failures reported in the two November 11, 2026 validation runs. It does not change the production database schema or deployment credentials.

## Offline unit-test failures

The failing `web/test/assistant-draft-local.test.ts` and `web/test/session-expiry.test.ts` supplied incomplete IndexedDB fixtures: the real browser database opened by `web/src/app/offline.ts` at version 4 uses `snapshots`, `queue`, `assistant-drafts`, and `replay-locks`. The tests omitted `replay-locks`, so explicit cleanup threw before deleting the remaining stores. The production function swallowed that exception as a best-effort cleanup failure.

Both suites now share `web/test/support/offlineIndexedDb.ts`, a small asynchronous transaction-aware fixture with all four stores, a cursor that must finish before transaction completion, and rollback on abort. Tests additionally cover retaining other accounts' unsent drafts and queues, removing replay leases, and clearing the stores that remain in a partially migrated database.

`web/src/app/offline.ts` now selects only object stores that actually exist. A partially migrated or damaged database missing an optional store no longer prevents deletion of available private data. Authentication expiry still **preserves** unsent work; explicit logout deletes the signed-out account's queue, drafts, and replay lease. An IndexedDB failure can still make deletion best-effort; the signed-out authorization marker prevents access while signed out.

## Docker QA database startup

`qa/compose.yml` mounted a `mode=0700` tmpfs over `/var/lib/postgresql` without supplying owner IDs. The PostgreSQL 18 image uses the versioned data directory `/var/lib/postgresql/18/docker` and its `postgres` user runs as UID/GID 999. The original tmpfs was not traversable by that user, causing `mkdir: cannot create directory '/var/lib/postgresql': Permission denied`.

The disposable PostgreSQL tmpfs now uses `mode=0700,uid=999,gid=999`, retaining its private permissions and ephemeral behavior without publishing any ports or touching production data.

`qa/run.mjs` now recognizes a failed `docker compose up` while polling gateway readiness. This avoids a long wait for a gateway that can never start after a dependency has exited with an error. New native tests assert the PostgreSQL ownership contract and fail-fast cleanup.

## Verification in this environment

- Passed: 124 native tests across acceptance (37), SMTP (7), avatars (7), quantitative metrics (8), domain (13), nested groups (19), editor (28) and backup (5). This includes 10 QA infrastructure/runner checks and fail-fast cleanup.
- Passed: a direct executable VM test of the actual `web/src/app/offline.ts` with the new IndexedDB fixture (expiry preservation, explicit cleanup and cross-account isolation).
- Passed: standalone strict TypeScript checking of the new test support module, with an isolated empty `typeRoots` to avoid the incomplete dependency installation.
- Passed: `node --check qa/run.mjs` and documentation-link checks.
- Not run here: full `npm test`, `npm run coverage`, `npm run build`, Docker QA, build gates and final image smoke. The npm dependency registry was unavailable; `npm ci` could not download `yaml@2.9.1` or provide Vitest. Docker Engine is not installed in this container.

These improvements address the reproduced failures. They **do not** certify that the downstream Docker integration or final image gates will pass on a real Docker host; run them there.

## Retest sequence (Node 26 and local Docker Engine)

From `App/`, in a shell with `set -e` so that one failed gate prevents running later gates:

```sh
set -e
npm ci --no-fund --ignore-scripts
npm run typecheck
npm run test:domain:runtime
npm test
npm run coverage
npm run qa:coverage:evidence
npm run qa:docker
npm run qa:prove-build-gates
npm run build
npm run qa:smoke:final
```

Check `docker info` and `docker compose version` before the Docker steps. The Compose QA stack is isolated and ephemeral, and `qa/run.mjs` removes its own volumes after a run. **Do not** apply `docker compose down -v` to the production Compose stack.
