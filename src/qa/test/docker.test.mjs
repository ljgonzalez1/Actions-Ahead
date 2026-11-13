import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ALLOWED_ENV, COMPOSE_FILE, MAILPIT_IMAGE, assertLocalDaemon, dockerEnv, gatewayDefaults, parseArgs, postgresUid, qaImages } from '../docker.mjs';
import { copied as prepareCopies } from '../prepare.mjs';

const QA = dirname(dirname(fileURLToPath(import.meta.url)));
const SRC = dirname(QA);
const ROOT = dirname(SRC);
const hasCompose = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' }).status === 0;
const tmp = mkdtempSync(join(tmpdir(), 'ap-qa-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

describe('qa:docker options', () => {
  it('runs integration, stack, e2e and smoke by default', () => {
    assert.deepEqual(parseArgs([]).phases, ['integration', 'stack', 'e2e', 'smoke']);
  });
  it('adds the stack when e2e or smoke need it, and keeps the order of the phases', () => {
    assert.deepEqual(parseArgs(['--only=smoke,integration']).phases, ['integration', 'stack', 'smoke']);
    assert.deepEqual(parseArgs(['--skip=e2e,smoke', '--unit']).phases, ['unit', 'integration', 'stack']);
  });
  it('passes the browsers, coverage and keep', () => {
    const o = parseArgs(['--browsers=chromium,firefox', '--coverage', '--keep']);
    assert.deepEqual(o.browsers, ['chromium', 'firefox']);
    assert.equal(o.coverage, true);
    assert.equal(o.keep, true);
  });
  it('refuses unknown options, phases and browsers', () => {
    assert.throws(() => parseArgs(['--fast']), /unknown option/);
    assert.throws(() => parseArgs(['--only=deploy']), /unknown phase/);
    assert.throws(() => parseArgs(['--browsers=edge']), /unknown browser/);
  });
});

describe('qa:docker safety', () => {
  it('forwards only the allowed variables of the shell, never a setting or a secret', () => {
    const env = dockerEnv({ PATH: '/bin', HOME: '/h', DB_PASSWORD: 'x', JWT_SECRET: 'y', ADMIN_PASSWORD: 'z', DATABASE_URL: 'postgres://', COMPOSE_PROFILES: 'postgres' }, { QA_OUT: '/o' });
    assert.deepEqual(env, { PATH: '/bin', HOME: '/h', QA_OUT: '/o' });
    for (const k of ALLOWED_ENV) assert.doesNotMatch(k, /PASSWORD|SECRET|KEY|TOKEN|DATABASE|S3_|DB_/);
  });
  it('only talks to the local Docker daemon', () => {
    assert.doesNotThrow(() => assertLocalDaemon({}, () => 'unix:///var/run/docker.sock'));
    assert.throws(() => assertLocalDaemon({ DOCKER_HOST: 'tcp://prod.example.org:2376' }, () => 'unix:///var/run/docker.sock'), /refuses DOCKER_HOST/);
    assert.throws(() => assertLocalDaemon({}, () => 'ssh://deploy@prod.example.org'), /refuses the Docker context/);
  });
  it('never copies the settings of an installation, its files or dependencies into the work volume', () => {
    const src = '/source';
    for (const p of ['/source/.env', '/source/s3', '/source/src/node_modules', '/source/src/app/dist', '/source/.git', '/source/src/qa/out']) assert.equal(prepareCopies(p, src), false, p);
    for (const p of ['/source/example.env', '/source/src/s3', '/source/src/app/src/main.tsx', '/source/src/qa/qa.env']) assert.equal(prepareCopies(p, src), true, p);
  });
  it('has no published port, an internal network for the services and example credentials only', () => {
    const t = readFileSync(COMPOSE_FILE, 'utf8');
    assert.doesNotMatch(t, /^\s+ports:/m);
    assert.match(t, /sandbox:\n\s+internal: true/);
    const env = readFileSync(join(QA, 'qa.env'), 'utf8');
    for (const line of env.split('\n').filter((l) => /^[A-Z0-9_]*(PASSWORD|SECRET|SECRET_KEY)=/.test(l))) assert.match(line, /=change-this-/, line);
  });
});

describe('qa:docker images and gateway', () => {
  it('uses the recommended images of the repository unless the shell names others', () => {
    const images = qaImages({}, ROOT);
    assert.match(images.QA_NODE_IMAGE, /^node:\d+\.\d+\.\d+-alpine/);
    assert.match(images.QA_POSTGRES_IMAGE, /^postgres:18\./);
    assert.equal(images.QA_MAILPIT_IMAGE, MAILPIT_IMAGE);
    assert.equal(qaImages({ QA_NODE_IMAGE: 'node:26-slim' }, ROOT).QA_NODE_IMAGE, 'node:26-slim');
  });
  it('knows the PostgreSQL user of the Alpine and of the Debian images', () => {
    assert.equal(postgresUid('postgres:18.7-alpine3.24'), 70);
    assert.equal(postgresUid('postgres:18.7-trixie'), 999);
  });
  it('gives the gateway the defaults of its Dockerfile', () => {
    const pairs = new Map(gatewayDefaults(readFileSync(join(SRC, 'gateway', 'Dockerfile'), 'utf8')));
    assert.equal(pairs.get('GATEWAY_BODY_MAX'), '134217728');
    assert.equal(pairs.get('BACKEND_UPSTREAM'), 'backend:3001');
    assert.equal(pairs.get('APP_UPSTREAM'), 'app:3000');
    assert.equal(pairs.get('API_BASE_PATH'), '/api/');
    assert.ok(pairs.has('TRUSTED_PROXIES'));
    assert.throws(() => gatewayDefaults('FROM nginx'), /ENV block/);
  });
  it('is a valid Compose file for every service', { skip: !hasCompose && 'docker compose is not installed' }, () => {
    const gw = join(tmp, 'gateway.env');
    writeFileSync(gw, 'GATEWAY_BODY_MAX=134217728\n');
    const env = { ...dockerEnv(process.env, qaImages({}, ROOT)), QA_SOURCE: ROOT, QA_OUT: tmp, QA_GATEWAY_ENV: gw, QA_PG_UID: '70' };
    const r = spawnSync('docker', ['compose', '--project-name', 'apqatest', '--file', COMPOSE_FILE, '--env-file', '/dev/null', 'config', '--services'], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.trim().split('\n').sort(), ['app', 'backend', 'db', 'db-backup', 'e2e', 'gateway', 'integration', 'mail', 'migrate', 'prepare', 's3', 'smoke']);
  });
});
