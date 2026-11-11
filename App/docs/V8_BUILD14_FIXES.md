# v0.8.0-alpha.8 build.14 — SMTP and Docker regression corrections

## Failures reported on build.13

1. `api/test/reset-invalidation.test.ts`: 5 cases received `404 feature-disabled` instead of the expected `202` from `/api/auth/password-reset`. The fixture replaced `Accounts.mail` with an in-process capture mailer but left `Accounts.mailReady` wired to the unconfigured original `AdminSmtp`. The fixture now wires the readiness callback to the injected capture mailer. A negative test ensures reset issuance and confirmation still return 404 when that mailer is unavailable. The production verification gate is **not** disabled.
2. `api/test/admin-smtp.test.ts`: the message body `Hello <user>!\nSecond line.` was rejected with `400 invalid-body` instead of reaching the expected `422` SMTP-not-verified gate. `validAdminSmtpBody` now allows LF, CRLF and tab in message **bodies**, retaining strict single-line header validation and rejecting NUL, ESC, bare CR, other control bytes and text longer than 20,000 characters. HTML formatting escapes content first, then converts line breaks to `<br>`. Added native and HTTP regression tests.
3. `qa:docker`, `qa:prove-build-gates`, `qa:smoke:final`: the build context excluded the public `example.env` and `template.env` files because `.dockerignore` matched `**/*.env`, even though all three Dockerfiles copy those files. The public examples are explicitly re-included **after** the wildcard exclusion; private `.env` and `.env.*` remain excluded. Added a static native regression test. Also corrected the root `.gitignore` typo `exmaple.env` -> `example.env`.

## Verification in the current execution environment

- Native QA acceptance: 36 passed.
- Native SMTP cryptography and multiline-body validation: 7 passed.
- Native avatar tests: 7 passed.
- Native quantitative model tests: 8 passed.
- Native group tests: 19 passed (with temporary workspace package symlinks).
- Native editor tests: 28 passed (with temporary workspace package symlinks).
- Native backup tests: 5 passed.
- Documentation and example-env check: passed.
- Syntax parse with the local TypeScript compiler for modified TypeScript files: passed.

**Total: 110 native tests passed.** These are not the entire Vitest suite. `npm ci --offline` failed because `yaml@2.9.1` is not cached, and the online attempt timed out. Docker is unavailable here. Therefore `npm run typecheck`, full `npm test`, `npm run coverage`, `npm run qa:docker`, `npm run qa:prove-build-gates` and `npm run qa:smoke:final` have not been demonstrated in this environment. In particular, the six reported Fastify tests require confirmation with Vitest on the target machine. No tests were deleted or skipped to conceal failures.

## Full validation on a machine with Node and Docker

```bash
cd App
npm ci --no-audit --no-fund --ignore-scripts
npm run typecheck
npm test -w api -- test/reset-invalidation.test.ts test/admin-smtp.test.ts
npm test
npm run coverage
npm run qa:coverage:evidence
npm run qa:docker
npm run qa:prove-build-gates
npm run build
npm run qa:smoke:final
```

The full-scale/real-infrastructure suites have additional explicit resource and environment prerequisites. Normal Vitest's optional skips should not be reported as passes.

No Docker Swarm implementation has been added.
