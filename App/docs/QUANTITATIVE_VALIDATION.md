# Quantitative feature validation record

This is a factual record of the checks performed in the archive's preparation environment. It is not a release certification.

| Command / check | Result |
|---|---|
| `npm run test:metrics:runtime` | PASS, 7/7 native Node tests |
| `npm run test:backup` | PASS, 5/5 native Node tests |
| `npm run check:docs` | PASS, 9 Markdown links/files; environment example coverage |
| Shared-core TypeScript semantic analysis | PASS in a local compiler run using temporary stubs for unavailable external packages; cannot substitute for real `npm run typecheck` |
| TypeScript/TSX syntax parsing | PASS in changed source and test files |
| `npm ci` | NOT COMPLETED: npm registry could not be reached (DNS `EAI_AGAIN`); offline cache lacked required packages |
| `npm run typecheck`, all Vitest suites, `npm run coverage`, `npm run build` | NOT VERIFIED with installed real dependencies |
| Docker Compose integration | NOT VERIFIED: Docker unavailable in the preparation environment |
| Production PostgreSQL concurrency, external S3, browser PWA | NOT VERIFIED end-to-end |

The expected regression commands on an environment with network and Docker are:

```bash
npm ci
npm run typecheck
npm test
npm run coverage
npm run build
docker compose config --quiet
docker compose build
docker compose up -d
```

The added tests are `shared/core/test/metrics.test.ts`, `api/test/quantitative-progress.test.ts`, `web/test/quantitative-slider.test.ts` and `scripts/test-metrics-native.mjs`. The existing test suites have not been deleted or shortened. The API integration suite exercises serialized competing reservations with PGlite; it requires actual project dependencies to execute.
