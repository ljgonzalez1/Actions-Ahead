# v0.8.0-alpha.8 — build.8 avatar registration test regression

This release is a **test correction** on top of build.7, not a modification to registration requirements.

## Root cause

`api/test/avatars.test.ts` used `Avatar-pass12345` for registration and subsequent login. It fails the shared `passwordProblems()` policy because the numeric characters `12345` are all adjacent. Account registration checks the password **before** avatar validation, so the four account-request avatar tests could not exercise their intended paths:

- Valid requests failed with HTTP 422 instead of 202.
- The unsupported avatar content test received `password-policy` instead of `avatar-invalid`.
- Rejection and expiry scenarios never reached the pending-account setup.

## Correction

The positive account-request fixture now uses `Avatar-p4ss-w0rd`. It includes two nonadjacent digits, lowercase, uppercase and a non-edge symbol, and passes `passwordProblems()` using the existing production policy. The same credential is used for the login after approval. No production code or validation was changed.

Two additional API integration test cases were added:

1. Confirm the valid fixture passes `passwordProblems()` and the old fixture correctly fails the `digits` rule.
2. Confirm an invalid password fails registration with `password-policy` before creating a pending user or uploading an avatar to the object store.

A failed positive request now includes the response body in its Vitest assertion output, and the invalid-avatar test explicitly checks HTTP 422.

## Verification in the editing environment

| Verification | Result |
| --- | --- |
| Direct import and execution of the shared password policy | Passed: new credential valid; old credential rejected for adjacent digits |
| Avatar native runtime | 7/7 passed |
| Quantitative native runtime | 8/8 passed |
| Groups native runtime | 19/19 passed |
| Editor native runtime | 28/28 passed |
| Backup native tests | 5/5 passed |
| Documentation and env example checks | Passed |
| API Vitest integration | **Not run**: npm dependencies unavailable in this environment |
| Full typecheck, web tests, build and coverage | **Not run**: npm dependency installation unsuccessful |

## Commands to run in the full development environment

From `Action-Plan/App`:

```sh
npm ci
npm run typecheck
npm test -w api -- test/avatars.test.ts
npm test
npm run build
npm run coverage
```

`npm typecheck` without `run` is not a valid npm invocation. The repository script is `npm run typecheck`.

The archive preserves all previous functionality, tests and the existing Docker Compose deployment. Docker Swarm has not been introduced.
