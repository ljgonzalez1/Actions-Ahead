# Build.9 validation record — SMTP administration

Source: Action Plan build.8. All previous application features and test suites are retained; no Docker Swarm was introduced.

## Checks executed in the provided environment

- `npm run test:smtp:runtime`: **6 / 6 passed** — key format, AES-256-GCM round-trip, random IV, incorrect key rejection, ciphertext tampering, separate keys.
- `npm run test:avatar:runtime`: **7 / 7 passed**.
- `npm run test:metrics:runtime`: **8 / 8 passed**.
- `npm run test:groups:runtime`: **19 / 19 passed**.
- `npm run test:editor:runtime`: **28 / 28 passed**.
- `npm run test:backup`: **5 / 5 passed**.
- `npm run check:docs`: passed (16 Markdown files, 94 base env variables, 93 reader names).
- TypeScript compiler syntax parser: no syntax diagnostics in modified TypeScript and TSX files.
- Six base SMTP UI translation dictionaries: all 52 entries present and nonempty (checked through Node's TS strip mode).

**73 native tests passed.**

## Not verified here

`npm ci` could not fetch `yaml@2.9.1`; a subsequent normal attempt also did not finish. The environment therefore has no functional Vitest, Nodemailer, Kysely or PGlite installation. As a result, this build **has not passed** `npm run typecheck`, API/web Vitest, `npm run build`, `npm run coverage`, Docker Compose or live SMTP2Go acceptance here. Do not claim deployment readiness solely from the native tests.

New (not yet executed) integration cases are provided in `api/test/admin-smtp.test.ts` and `web/test/smtp-labels.test.ts`, including administrator access control, encrypted storage, no leaked secrets, version conflicts, code attempts, disabled/verified states, idempotent sends, concurrent retries and recipient mismatch.

## Local acceptance commands

```sh
npm ci --no-fund
npm run typecheck
npm test -w api -- test/admin-smtp.test.ts
npm test -w web -- test/smtp-labels.test.ts
npm test
npm run build
npm run coverage
```

For SMTP2Go acceptance, use a verified sender, send the challenge to a test inbox, confirm it, send to a controlled user, and verify disabling/reconfiguration prevents user mail.
