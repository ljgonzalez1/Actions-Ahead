# QA Build 22 — TypeScript 7 native-test transform compatibility

## Failure reproduced by build 22

`npm test` stopped on `scripts/test-editor-mode-native.mjs` with:

```
TypeError: Cannot read properties of undefined (reading 'ESNext')
```

Both final production Docker images also stopped at the image test stage while
loading `scripts/native-typescript-hook.mjs` for Node 26.

The issue was not the optional account avatar. TypeScript 7.0.2 is the project
compiler and its `typescript` package does not expose the legacy JavaScript
compiler API (`ModuleKind`, `transpileModule`). Build 22's native test hooks and
editor tests incorrectly tried to use that API. This is why the local
TypeScript typecheck and API tests could succeed while native Node 26 tests
failed in the container.

## Fix

- Use esbuild `transformSync` for native TypeScript transformations in both
  editor harnesses and the Node 26 synchronous module hook.
- Explicitly declare the already-locked `esbuild@^0.28.2` as a root development
  dependency so the root-level test runner does not rely on workspace hoisting.
- Keep TypeScript 7 as the compiler for the workspace `typecheck` command.
- Leave avatar functionality, uploads, database receipts, and security behavior
  unchanged. No default avatar is necessary to address these failures.
- Continue to run the full test, coverage, QA Docker, Docker build-gate proof,
  and final image smoke gates without skipping failures.

## Validate from App/

```sh
npm ci --no-fund --ignore-scripts
npm run typecheck
npm test
npm run coverage
npm run qa:coverage:evidence
npm run qa:docker
npm run qa:prove-build-gates
npm run build
npm run qa:smoke:final
```

The default avatar can be a UI placeholder when no account photo is stored;
that separate enhancement should not create an uploaded S3 object per account
or modify the semantics of an optional avatar.
