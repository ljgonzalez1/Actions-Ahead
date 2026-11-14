#!/usr/bin/env node
/** Run the independent POSIX backup tests within the same 1..8 process cap. */
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
const requested = Number(process.env.AP_TEST_MAX_WORKERS ?? 8);
if (!Number.isInteger(requested) || requested < 1 || requested > 8) {
  console.error('AP_TEST_MAX_WORKERS must be an integer between 1 and 8');
  process.exit(2);
}
const files = readdirSync('backup/test').filter((name) => name.endsWith('.test.mjs')).sort().map((name) => `backup/test/${name}`);
const child = spawnSync(process.execPath, [`--test-concurrency=${requested}`, '--test', ...files], {
  stdio: 'inherit', env: process.env,
});
if (child.error) console.error(child.error);
process.exit(child.status ?? 1);
