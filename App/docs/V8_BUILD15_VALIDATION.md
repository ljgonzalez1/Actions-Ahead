# Build.15 — test acceptance and verification

Source: build.14, unchanged application runtime aside from the addition of tests and the root test command. The change to the real-infrastructure suite preserves existing plan identity and progress when adding XOR steps for testing.

## Verified in this execution environment

- New `scripts/test-domain-matrix-native.mjs`: **13 passed, 0 failed**.
- Native QA / acceptance: **36 passed, 0 failed**.
- Existing native SMTP: **7 passed**; avatars: **7 passed**; metrics: **8 passed**; groups: **19 passed**; editors: **28 passed**; backup: **5 passed**.
- Total native tests executed: **123 passed**, **0 failed**.
- `npm run check:docs`: links and environment example passed.
- TypeScript syntax parse: **433 TS/TSX files with no syntax diagnostics** (not a typecheck).

## Not verified

- `npm run typecheck`, full Vitest suites (including new `domain-matrix-v8.test.ts` and modified offline suite), measured coverage, E2E browser, two-instance PostgreSQL and Docker image gates.
- The 125 criteria in `V8_TEST_4_TO_7_MATRIX.csv` are **not** all complete: features needing live infrastructure, a real PWA and mobile-device acceptance remain open.
- The real-infrastructure scenario is opt-in and never targets production. Do not set `QA_REAL_INFRA` outside the isolated QA Compose network.

Do not treat the passing native tests as proof of unexecuted browser, scheduler, crash-recovery or failover scenarios.
