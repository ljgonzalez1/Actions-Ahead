# Build 21 patch: native TypeScript QA and committed attachment acknowledgement

> The TypeScript compiler-based transform documented below was superseded by
> `QA_BUILD_22_TYPESCRIPT_7_TRANSFORM_FIX.md`: TypeScript 7 no longer exposes the
> legacy JavaScript Compiler API. The current native test transformer uses esbuild.

## Problem and fix

1. **Node 26 native tests:** Node 26 removed `--experimental-transform-types`. The compatibility runner did not pass that flag but then relied on Node 26's strip-only loader, which rejects parameter properties in application classes. `scripts/native-typescript-hook.mjs` now transforms local TypeScript test imports using esbuild, which is compatible with the project’s TypeScript 7 typecheck. Node 22–25 keep their previous native-test flag. Both editor VM test suites now use esbuild as well.
2. **Attachment `COMMIT` fault injection:** The old regression test intercepted the first call to `kysely.transaction()` from any request-related activity, which was not guaranteed to be the upload's account transaction. The test now intercepts only the transaction in the `X-Op-Id` async operation scope. Its injected error happens **after** the real transaction callback and commit complete. The existing production rule remains intact: a committed private object and its operation receipt survive a lost commit acknowledgement and are not deleted or uploaded twice.

Both fixes retain the mandatory Dockerfile `typecheck`, `test`, `coverage` and evidence gates. The follow-up TypeScript 7 compatibility fix explicitly declares esbuild (already a dependency of the API workspace) in the root development dependencies; no production limits, authorization policies, storage formats or database migrations were changed.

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
