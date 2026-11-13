#!/usr/bin/env node
/** Gated production builds: test stages are dependencies of clean runtime targets. */
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const max = Number(process.env.AP_TEST_MAX_WORKERS ?? 8);
if (!Number.isInteger(max) || max < 1 || max > 8) throw Error('AP_TEST_MAX_WORKERS must be 1..8');
const services = ['api', 'web', 'gateway', 'storage'];
const report = { schema: 1, status: 'running', services: [] };
try {
  for (const name of services) {
    const started = Date.now();
    const tag = `action-plan-${name === 'storage' ? 's3' : name}:qa`;
    console.log(`[prod-docker-build] ${name}: gated target -> ${tag}`);
    const args = ['build', '--progress=plain', '--file', `${name}/Dockerfile`, '--target', 'target',
      '--tag', tag, '--build-arg', `AP_TEST_MAX_WORKERS=${max}`, root];
    execFileSync('docker', args, { stdio: 'inherit', timeout: 2 * 60 * 60 * 1000 });
    const inspected = JSON.parse(execFileSync('docker', ['image', 'inspect', tag], { encoding: 'utf8' }))[0];
    if (!inspected?.Config?.Healthcheck) throw Error(`No HEALTHCHECK on ${tag}`);
    report.services.push({ name, tag, sizeBytes: inspected.Size, durationMs: Date.now() - started });
    console.log(`[prod-docker-build] ${name}: done; image size=${inspected.Size} bytes`);
  }
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = error.message; process.exitCode = 1; }
finally {
  mkdirSync('reports', { recursive: true });
  writeFileSync('reports/qa-prod-docker-build.json', JSON.stringify(report, null, 2) + '\n');
  console.log(`[prod-docker-build] ${report.status}, ${report.services.length}/${services.length} images`);
}
