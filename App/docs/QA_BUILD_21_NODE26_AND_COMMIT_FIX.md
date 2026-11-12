# Build 21 patch: native TypeScript QA and committed attachment acknowledgement

## Problem and fix

1. **Node 26 native tests:** Node 26 removed `--experimental-transform-types`. The compatibility runner did not pass that flag but then relied on Node 26's strip-only loader, which rejects parameter properties in application classes. `scripts/native-typescript-hook.mjs` now transforms local TypeScript test imports using the existing `typescript` development dependency. Node 22–25 keep their previous native-test flag. Both editor VM test suites also use the TypeScript compiler rather than an unavailable built-in transform mode.
2. **Attachment `COMMIT` fault injection:** The old regression test intercepted the first call to `kysely.transaction()` from any request-related activity, which was not guaranteed to be the upload's account transaction. The test now intercepts only the transaction in the `X-Op-Id` async operation scope. Its injected error happens **after** the real transaction callback and commit complete. The existing production rule remains intact: a committed private object and its operation receipt survive a lost commit acknowledgement and are not deleted or uploaded twice.

Both fixes retain the mandatory Dockerfile `typecheck`, `test`, `coverage` and evidence gates. No package dependencies, production limits, authorization policies, storage formats or database migrations were changed.

## Validation

From `App/`, after installing dependencies:

```sh
npm run typecheck
npm test
npm run coverage
npm run qa:coverage:evidence
npm run qa:docker
npm run qa:prove-build-gates
npm run build
npm run qa:smoke:final
```

The targeted regression can be run separately using:

```sh
npm exec -w api -- vitest run test/attachment-integrity-extended.test.ts --maxWorkers=1
npm run test:avatar:runtime
npm run test:editor:runtime
```

A passing local build does not replace the final-image smoke, which builds and checks the API and web images with their quality gates on the Docker host.
