#!/usr/bin/env node
/** Run TypeScript-native regressions on Node 22/24 and 26+.
 * Node 26 removed --experimental-transform-types and only strips erasable syntax.
 * Load the in-project TypeScript transformer on Node 26 for parameter properties.
 */
import { spawnSync } from 'node:child_process';
const major = Number(process.versions.node.split('.')[0]);
if (!Number.isSafeInteger(major) || major < 22) {
  console.error('Native tests require Node 22 or later');
  process.exit(2);
}
const vm = process.argv[2] === '--vm';
const paths = process.argv.slice(vm ? 3 : 2);
if (!paths.length || paths.some((p) => !/^scripts\/test-[a-z0-9-]+\.mjs$/.test(p))) {
  console.error('Usage: node scripts/native-test-runner.mjs [--vm] scripts/test-*.mjs [...]');
  process.exit(2);
}
const requested = Number(process.env.AP_TEST_MAX_WORKERS ?? 8);
if (!Number.isInteger(requested) || requested < 1 || requested > 8) {
  console.error('AP_TEST_MAX_WORKERS must be an integer between 1 and 8');
  process.exit(2);
}
const flags = [
  `--test-concurrency=${requested}`,
  ...(major < 26 ? ['--experimental-transform-types'] : ['--import', './scripts/native-typescript-hook.mjs']),
  ...(vm ? ['--experimental-vm-modules'] : []),
  '--test',
];
const result = spawnSync(process.execPath, [...flags, ...paths], { stdio: 'inherit', env: process.env });
if (result.error) { console.error(result.error); process.exit(1); }
process.exit(result.status ?? 1);
