#!/usr/bin/env node
/** Run the same TypeScript-native regression tests on Node 22/24 and Node 26+.
 * Node 26 removed the experimental transform-types flag: transformation is built in.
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
const flags = [...(major < 26 ? ['--experimental-transform-types'] : []), ...(vm ? ['--experimental-vm-modules'] : []), '--test'];
const result = spawnSync(process.execPath, [...flags, ...paths], { stdio: 'inherit', env: process.env });
if (result.error) { console.error(result.error); process.exit(1); }
process.exit(result.status ?? 1);
