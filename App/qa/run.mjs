#!/usr/bin/env node
/** Disposable Compose QA. Randomized project; never reads production .env or exposes ports. */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { resolve, join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { validateFinal } from './summary-final.mjs';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
const configuredWorkers = Number(process.env.AP_TEST_MAX_WORKERS ?? 8);
if (!Number.isInteger(configuredWorkers) || configuredWorkers < 1 || configuredWorkers > 8) {
  console.error('AP_TEST_MAX_WORKERS must be an integer between 1 and 8');
  process.exit(2);
}
const file = fileURLToPath(new URL('./compose.yml', import.meta.url));
const root = resolve(file, '../..');
// Deployment variables (DATABASE_URL, S3_ENDPOINT, COMPOSE_PROJECT_NAME, etc.)
// can be present in the operator's shell. Ignore them completely rather than
// rejecting QA: docker compose gets a fresh project name via CLI and a strict
// allowlisted environment. Never forward application or production secrets.
const project = `apqa${randomBytes(7).toString('hex')}`;
const args = ['compose', '--env-file', '/dev/null', '--project-name', project, '--file', file];
// Deliberately do not forward deployment secrets or application environment variables.
const allowedEnvKeys = ['PATH', 'HOME', 'DOCKER_CONFIG', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CERT_PATH', 'DOCKER_TLS_VERIFY', 'XDG_RUNTIME_DIR', 'SSL_CERT_FILE'];
const env = Object.fromEntries(allowedEnvKeys.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));
const run = (subArgs) => new Promise((resolveCode) => {
  const child = spawn('docker', [...args, ...subArgs], { cwd: root, stdio: 'inherit', env });
  child.on('error', (e) => { console.error(e.message); resolveCode(127); });
  child.on('exit', (code, signal) => resolveCode(signal ? 128 : (code ?? 1)));
});
const capture = (subArgs) => spawnSync('docker', [...args, ...subArgs], { cwd: root, env, encoding: 'utf8', timeout: 15000, maxBuffer: 6 * 1024 * 1024 });
let finished = false;
const cleanup = async () => { if (finished) return; finished = true; await run(['down', '--volumes', '--remove-orphans']); };
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void cleanup().then(() => process.exit(130)); });
async function checkEffectiveGateway(hasQaFailed = () => false) {
  // Poll while the runner is active: --abort-on-container-exit stops nginx afterward.
  for (let i = 0; i < 150; i++) {
    await sleep(500);
    if (hasQaFailed()) throw Error('QA services exited before gateway readiness (inspect the failing container logs above)');
    const ps = capture(['ps', '-q', 'qa-gateway']);
    if (ps.status !== 0 || !ps.stdout.trim()) continue;
    const check = capture(['exec', '-T', 'qa-gateway', 'nginx', '-t']);
    if (check.status !== 0) continue;
    const dump = capture(['exec', '-T', 'qa-gateway', 'nginx', '-T']);
    if (dump.status !== 0) continue;
    const config = dump.stdout + dump.stderr;
    if (!/worker_connections\s+768\s*;/.test(config) || !/client_max_body_size\s+134217728\s*;/.test(config)) {
      throw Error('Effective nginx configuration differs from the 768 connection / 128 MiB contract');
    }
    const nofile = capture(['exec', '-T', 'qa-gateway', 'sh', '-c', 'ulimit -n']);
    if (nofile.status !== 0 || Number(nofile.stdout.trim()) < 768) throw Error('nginx open-file limit is below 768');
    console.log(`Verified nginx -t/-T, worker_connections=768, client_max_body_size=134217728 and nofile=${nofile.stdout.trim()}`);
    return;
  }
  throw Error('Could not inspect running QA gateway with nginx -t/-T after the images were built');
}
try {
  const docker = spawnSync('docker', ['--version'], { env, encoding: 'utf8', timeout: 5000 });
  if (docker.status !== 0) throw Error('Docker Engine is required for qa:docker');
  // Never start test infrastructure on a remote/production Docker daemon.
  if ((env.DOCKER_HOST && env.DOCKER_HOST !== 'unix:///var/run/docker.sock') ||
      (env.DOCKER_CONTEXT && env.DOCKER_CONTEXT !== 'default')) {
    throw Error('QA refuses remote or non-default Docker contexts');
  }
  const context = spawnSync('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], { env, encoding: 'utf8', timeout: 5000 });
  if (context.status !== 0 || context.stdout.trim() !== 'unix:///var/run/docker.sock') {
    throw Error('QA requires the local /var/run/docker.sock daemon; remote or alternate contexts are forbidden');
  }
  // Build all disposable images before starting the gateway readiness deadline. A cold
  // image build can take several minutes: polling nginx during it would fail spuriously.
  const buildCode = await run(['build', '--build-arg', `AP_TEST_MAX_WORKERS=${configuredWorkers}`]);
  if (buildCode !== 0) throw Error(`QA image build failed (exit ${buildCode}); integration tests were not started`);
  let qaExitCode = null;
  const running = run(['up', '--no-build', '--abort-on-container-exit', '--exit-code-from', 'qa-runner'])
    .then((code) => { qaExitCode = code; return code; });
  const probe = checkEffectiveGateway(() => qaExitCode !== null && qaExitCode !== 0)
    .then(() => null, (e) => e);
  const [code, error] = await Promise.all([running, probe]);
  if (error) { console.error(error.message); process.exitCode = 1; }
  if (code !== 0) process.exitCode = code;
  // Always attempt extraction before down removes the isolated containers. Exporting a
  // failing run never turns it into success, and never replaces prior successful evidence.
  const folder = join(root, 'reports', code === 0 && !error ? 'qa-docker' : 'qa-failed', project);
  mkdirSync(folder, { recursive: true });
  const exportCode = await run(['cp', 'qa-runner:/qa/reports/.', folder]);
  if (exportCode !== 0 && code === 0 && !error) {
    console.error('QA succeeded but failed to export its mandatory reports');
    process.exitCode = 1;
  }
  if (code === 0 && !error && exportCode === 0) {
    try {
      const report = validateFinal(folder);
      console.log(`[qa-docker] verified ${report.total.passed}/${report.total.tests} tests, ${report.total.skipped} skipped, browser coverage ${report.coverage.browser.pct}%`);
      // Preserve the full per-file reports and HTML coverage generated by Vitest.
      for (const workspace of ['shared/config', 'shared/core', 'shared/i18n', 'api', 'web']) {
        const to = join(folder, 'coverage', workspace);
        mkdirSync(to, { recursive: true });
        const cpCode = await run(['cp', `qa-runner:/qa/${workspace}/coverage/.`, to]);
        if (cpCode !== 0) throw Error(`Could not export ${workspace} coverage files`);
      }
    } catch (e) {
      console.error(`[qa-docker] final report rejected: ${e.message}`);
      process.exitCode = 1;
    }
  }
  console.log(`[qa-docker] reports at ${folder} (${process.exitCode ? 'failed' : 'passed'})`);
} finally { await cleanup(); }
