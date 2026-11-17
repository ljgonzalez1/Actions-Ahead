#!/usr/bin/env node
/**
 * Docker QA (npm run qa:docker): the application from its sources on real, throw-away services,
 * WITHOUT building the production images (qa/compose.yml). Phases, in order:
 *
 *   unit         (opt-in) lint, typecheck and every unit test inside the Linux image of the QA
 *                (Alpine by default: the C library of the production images)
 *   integration  the integration suite of the API (backend/test-docker) on two real PostgreSQL
 *                servers, the real S3-compatible storage and an SMTP server
 *   stack        migrate + two API instances + the site + the gateway, built from the sources;
 *                checks the effective nginx configuration (nginx -t / -T, 768 connections, 128 MiB)
 *   e2e          Playwright (Chromium, Firefox, WebKit) against the gateway
 *   smoke        the smoke checks of a running stack (backend/test-docker/smoke/stack.mjs)
 *   screens      (opt-in, npm run screenshots) the screenshots of the landing page and the README:
 *                4 views × desktop and phone × light and dark, as WebP, copied to
 *                src/app/public/screens and assets/screens
 *
 *   node qa/docker.mjs [--only=integration,e2e] [--skip=smoke] [--unit] [--screens] [--coverage]
 *                      [--browsers=chromium,firefox] [--keep]
 *
 * Safety: a random Compose project, a strict environment (no variable of an installation reaches
 * Docker: the .env of the repository is never read), no published port, only the local Docker
 * daemon, and «down --volumes» of THAT project at the end (also on failure or Ctrl-C). Behind a
 * proxy that inspects TLS, QA_CA_CERT=/path/to/ca.pem lets «prepare» download the npm packages. Reports:
 * src/qa/out/ (e2e/report, coverage-docker/, summary.json). Needs Docker Engine with Compose v2,
 * 2 cores and 4 GB of memory; the first run downloads the images and the npm packages.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { baseImages } from '../scripts/base-images.mjs';

const QA = dirname(fileURLToPath(import.meta.url));
const SRC = dirname(QA);
const ROOT = dirname(SRC);
export const COMPOSE_FILE = join(QA, 'compose.yml');
export const OUT = join(QA, 'out');
export const NPM_CACHE_VOLUME = 'action-plan-qa-npm-cache';
export const MAILPIT_IMAGE = 'axllent/mailpit:v1.33.1';
export const PHASES = ['unit', 'integration', 'stack', 'e2e', 'smoke', 'screens'];
const DEFAULT_PHASES = ['integration', 'stack', 'e2e', 'smoke'];
const STACK = ['backend', 'app', 'gateway'];

/** Only these variables of the shell reach Docker (never a setting or a secret of an installation) */
export const ALLOWED_ENV = ['PATH', 'HOME', 'USER', 'LANG', 'TMPDIR', 'DOCKER_CONFIG', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CERT_PATH', 'DOCKER_TLS_VERIFY', 'XDG_RUNTIME_DIR', 'SSL_CERT_FILE', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy'];

/** The options of the command line */
export function parseArgs(argv) {
  const opts = { phases: [...DEFAULT_PHASES], coverage: false, keep: false, browsers: null };
  for (const a of argv) {
    const [k, v = ''] = a.split('=', 2);
    const list = () => v.split(',').map((s) => s.trim()).filter(Boolean);
    if (k === '--only') opts.phases = list();
    else if (k === '--skip') opts.phases = opts.phases.filter((p) => !list().includes(p));
    else if (k === '--unit') opts.phases = ['unit', ...opts.phases.filter((p) => p !== 'unit')];
    else if (k === '--screens') opts.phases = [...opts.phases.filter((p) => p !== 'screens'), 'screens'];
    else if (k === '--coverage') opts.coverage = true;
    else if (k === '--keep') opts.keep = true;
    else if (k === '--browsers') opts.browsers = list();
    else throw new Error(`unknown option ${a} (use --only=, --skip=, --unit, --screens, --coverage, --browsers=, --keep)`);
  }
  for (const p of opts.phases) if (!PHASES.includes(p)) throw new Error(`unknown phase «${p}» (phases: ${PHASES.join(', ')})`);
  // e2e, smoke and screens need the stack
  if (opts.phases.some((p) => p === 'e2e' || p === 'smoke' || p === 'screens') && !opts.phases.includes('stack')) opts.phases.push('stack');
  opts.phases = PHASES.filter((p) => opts.phases.includes(p));
  for (const b of opts.browsers ?? []) if (!['chromium', 'firefox', 'webkit'].includes(b)) throw new Error(`unknown browser «${b}»`);
  return opts;
}

/** The images of the QA: the recommended ones of the repository, or QA_*_IMAGE of the shell */
export function qaImages(env = process.env, root = ROOT) {
  const base = baseImages(root);
  return {
    QA_NODE_IMAGE: env.QA_NODE_IMAGE || base.backendNode,
    QA_POSTGRES_IMAGE: env.QA_POSTGRES_IMAGE || base.postgres,
    QA_VERSITYGW_IMAGE: env.QA_VERSITYGW_IMAGE || base.versitygw,
    QA_NGINX_IMAGE: env.QA_NGINX_IMAGE || base.nginx,
    QA_MAILPIT_IMAGE: env.QA_MAILPIT_IMAGE || MAILPIT_IMAGE,
    QA_PLAYWRIGHT_IMAGE: env.QA_PLAYWRIGHT_IMAGE || base.playwright,
  };
}

/** The user id of PostgreSQL in its image: 70 in the Alpine images, 999 in the Debian ones */
export const postgresUid = (image) => (/alpine/.test(image) ? 70 : 999);

/** The ENV defaults of src/gateway/Dockerfile, as «NAME=value» lines (the gateway of the QA gets them) */
export function gatewayDefaults(dockerfile) {
  const m = /^ENV ((?:.*\\\n)*.*)$/m.exec(dockerfile.slice(dockerfile.indexOf('ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS')));
  if (!m) throw new Error('src/gateway/Dockerfile: the ENV block of the defaults was not found');
  return m[1]
    .split('\\\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((pair) => {
      const i = pair.indexOf('=');
      if (i < 1) throw new Error(`src/gateway/Dockerfile: «${pair}» is not NAME=value`);
      return [pair.slice(0, i), pair.slice(i + 1)];
    });
}

/** QA_CA_CERT: the certificate authority of a proxy that inspects TLS, for the npm downloads of «prepare» */
export function caCert(env) {
  const file = env.QA_CA_CERT?.trim();
  if (!file) return {};
  if (!existsSync(file)) throw new Error(`QA_CA_CERT=${file}: the file does not exist`);
  return { QA_CA_CERT: file, QA_CA_IN_CONTAINER: '/qa-ca.pem' };
}

/** The environment Docker runs with: the allowed variables of the shell and the paths of this run */
export function dockerEnv(env, extra) {
  const out = {};
  for (const k of ALLOWED_ENV) if (env[k] !== undefined) out[k] = env[k];
  return { ...out, ...extra };
}

/** Throws unless Docker talks to the local daemon (never a remote or production one) */
export function assertLocalDaemon(env, inspect) {
  const host = env.DOCKER_HOST ?? '';
  if (host && !host.startsWith('unix://') && !host.startsWith('npipe://')) throw new Error(`QA refuses DOCKER_HOST=${host}: only the local Docker daemon`);
  const endpoint = inspect();
  if (!/^(unix|npipe):\/\//.test(endpoint)) throw new Error(`QA refuses the Docker context endpoint ${endpoint || '(unknown)'}: only the local daemon`);
}

const log = (m) => console.log(`[qa:docker] ${m}`);

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const project = `apqa${randomBytes(5).toString('hex')}`;
  const images = qaImages();
  const scratch = join(tmpdir(), `${project}-gateway.env`);
  writeFileSync(scratch, `${gatewayDefaults(readFileSync(join(SRC, 'gateway', 'Dockerfile'), 'utf8')).map(([k, v]) => `${k}=${v}`).join('\n')}\n`);
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(join(OUT, 'e2e'), { recursive: true });
  const env = dockerEnv(process.env, {
    ...images,
    QA_PG_UID: String(postgresUid(images.QA_POSTGRES_IMAGE)),
    QA_SOURCE: ROOT,
    QA_OUT: OUT,
    QA_GATEWAY_ENV: scratch,
    QA_COVERAGE: opts.coverage ? '1' : '',
    QA_E2E_ARGS: (opts.browsers ?? []).map((b) => `--project=${b}`).join(' '),
    ...caCert(process.env),
    COMPOSE_PROJECT_NAME: project,
  });
  const base = ['compose', '--project-name', project, '--project-directory', QA, '--file', COMPOSE_FILE, '--env-file', '/dev/null'];
  const capture = (args, timeout = 60_000) => spawnSync('docker', args, { env, encoding: 'utf8', timeout, maxBuffer: 32 * 1024 * 1024 });
  const compose = (args) =>
    new Promise((resolveCode) => {
      const child = spawn('docker', [...base, ...args], { env, stdio: 'inherit' });
      child.on('error', (e) => {
        console.error(e.message);
        resolveCode(127);
      });
      child.on('exit', (code, signal) => resolveCode(signal ? 128 : (code ?? 1)));
    });

  const results = [];
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    rmSync(scratch, { force: true });
    if (opts.keep) {
      log(`--keep: the stack «${project}» is still running. Remove it with:\n  docker compose -p ${project} -f ${COMPOSE_FILE} down --volumes`);
      return;
    }
    log(`removing the throw-away project «${project}» (containers and its volumes)`);
    await compose(['down', '--volumes', '--remove-orphans', '--timeout', '5']);
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void cleanup().then(() => process.exit(130)));

  const phase = async (name, fn) => {
    const t0 = Date.now();
    log(`── ${name} ──`);
    let ok = false;
    try {
      ok = await fn();
    } catch (e) {
      console.error(`[qa:docker] ${name}: ${e instanceof Error ? e.message : e}`);
    }
    results.push({ phase: name, ok, seconds: Math.round((Date.now() - t0) / 1000) });
    if (!ok) throw new Error(`${name} failed`);
  };

  try {
    if (capture(['version', '--format', '{{.Server.Version}}']).status !== 0) throw new Error('Docker Engine is required (docker version failed)');
    if (capture(['compose', 'version']).status !== 0) throw new Error('Docker Compose v2 is required (docker compose version failed)');
    assertLocalDaemon(process.env, () => capture(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']).stdout?.trim() ?? '');
    capture(['volume', 'create', NPM_CACHE_VOLUME]);
    log(`project ${project}; images: ${Object.values(images).join(', ')}`);

    await phase('services', async () => (await compose(['up', '--detach', '--wait', '--wait-timeout', '300', 'db', 'db-backup', 's3', 'mail'])) === 0);
    await phase('prepare', async () => (await compose(['run', '--rm', '--no-deps', 'prepare'])) === 0);
    if (opts.phases.includes('unit')) {
      await phase('unit', async () => (await compose(['run', '--rm', '--no-deps', '--workdir', '/work/src', 'integration', 'sh', '-c', 'npm run lint && npm run typecheck && npm test'])) === 0);
    }
    if (opts.phases.includes('integration')) await phase('integration', async () => (await compose(['run', '--rm', 'integration'])) === 0);
    if (opts.phases.includes('stack')) {
      await phase('stack', async () => {
        if ((await compose(['run', '--rm', '--no-deps', 'migrate'])) !== 0) return false;
        if ((await compose(['up', '--detach', '--wait', '--wait-timeout', '300', '--no-deps', ...STACK])) !== 0) return false;
        const t = capture([...base, 'exec', '-T', 'gateway', 'nginx', '-t']);
        if (t.status !== 0) throw new Error(`nginx -t failed:\n${t.stderr}`);
        const dump = capture([...base, 'exec', '-T', 'gateway', 'nginx', '-T']);
        const config = `${dump.stdout}${dump.stderr}`;
        if (!/worker_connections\s+768\s*;/.test(config) || !/client_max_body_size\s+134217728\s*;/.test(config)) {
          throw new Error('the effective nginx configuration differs from the 768 connections / 128 MiB contract');
        }
        const nofile = capture([...base, 'exec', '-T', 'gateway', 'sh', '-c', 'ulimit -n']).stdout?.trim();
        if (!(Number(nofile) >= 768)) throw new Error(`the open-file limit of nginx (${nofile}) is below 768`);
        log(`gateway: nginx -t ok, worker_connections 768, client_max_body_size 134217728, nofile ${nofile}`);
        return true;
      });
    }
    if (opts.phases.includes('e2e')) await phase('e2e', async () => (await compose(['run', '--rm', '--no-deps', 'e2e'])) === 0);
    if (opts.phases.includes('smoke')) await phase('smoke', async () => (await compose(['run', '--rm', '--no-deps', 'smoke'])) === 0);
    if (opts.phases.includes('screens')) {
      await phase('screens', async () => {
        if ((await compose(['run', '--rm', '--no-deps', '-e', 'E2E_SCREENS=1', '-e', 'QA_E2E_ARGS=', 'e2e'])) !== 0) return false;
        if ((await compose(['run', '--rm', '--no-deps', '--workdir', '/work/src', 'integration', 'node', 'qa/screens.mjs', '/out/e2e/screens'])) !== 0) return false;
        const shots = readdirSync(join(OUT, 'e2e', 'screens')).filter((f) => f.endsWith('.webp'));
        for (const dest of [join(SRC, 'app', 'public', 'screens'), join(ROOT, 'assets', 'screens')]) {
          mkdirSync(dest, { recursive: true });
          for (const f of shots) copyFileSync(join(OUT, 'e2e', 'screens', f), join(dest, f));
        }
        log(`${shots.length} screenshots copied to src/app/public/screens and assets/screens`);
        return shots.length === 16;
      });
    }
  } catch (e) {
    process.exitCode = 1;
    console.error(`[qa:docker] ${e instanceof Error ? e.message : e}`);
    if (results.some((r) => r.phase === 'stack')) await compose(['logs', '--no-color', '--tail', '120', ...STACK, 'migrate']);
  } finally {
    // The reports were written by root inside the containers: give them back to this user
    if (typeof process.getuid === 'function' && process.getuid() !== 0 && existsSync(OUT)) {
      await compose(['run', '--rm', '--no-deps', '--entrypoint', 'chown', 'integration', '-R', `${process.getuid()}:${process.getgid()}`, '/out']);
    }
    await cleanup();
    writeFileSync(join(OUT, 'summary.json'), `${JSON.stringify({ project, images, results }, null, 2)}\n`);
    for (const r of results) log(`${r.ok ? 'pass' : 'FAIL'}  ${r.phase.padEnd(12)} ${r.seconds} s`);
    log(process.exitCode ? 'FAILED (reports in src/qa/out/)' : 'every phase passed (reports in src/qa/out/)');
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) await main();
