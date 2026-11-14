import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const base = new URL('../', import.meta.url);
const file = (name) => readFileSync(new URL(name, base), 'utf8');

// These are static and fail-closed tests, NOT a substitute for a live PostgreSQL
// primary/subscriber integration run with transaction rollback and restart.
test('source publication includes only application tables and NOTIFY is transactional', () => {
  const source = file('source.sql');
  const worker = file('worker.sh');
  assert.match(source, /AFTER INSERT OR UPDATE OR DELETE/);
  assert.match(source, /pg_notify\('action_plan_backup_commit'/);
  assert.match(worker, /pubname='action_plan_backup_publication'/);
  assert.match(worker, /CREATE PUBLICATION/);
  assert.match(worker, /CREATE SUBSCRIPTION/);
  assert.match(worker, /confirmed_flush_lsn/);
  assert.match(worker, /backup_control/);
  assert.match(worker, /BACKUP_IDLE_S:=5/);
  assert.match(worker, /BACKUP_MAX_DELAY_S:=300/);
  assert.match(worker, /BACKUP_WAL_WARN_BYTES/);
});

test('restore requires explicit confirmation, S3 verification and stopped database clients', () => {
  const source = file('restore.sh');
  assert.match(source, /BACKUP_RESTORE_CONFIRM/);
  assert.match(source, /BACKUP_RESTORE_S3_VERIFIED/);
  assert.match(source, /pg_stat_activity/);
  assert.match(source, /pg_restore --exit-on-error --single-transaction/);
  assert.match(source, /_pre_restore/);
  assert.match(source, /offline_epoch/);
  assert.match(source, /token_version=token_version\+1/);
});

test('unsafe/missing confirmation is rejected before any database connection', () => {
  const worker = new URL('worker.sh',base).pathname;
  const result = spawnSync('sh',[worker], { env: { PATH: process.env.PATH, DB_HOST:'db',DB_PASSWORD:'not-a-real-password',BACKUP_DB_PASSWORD:'also-not-real',BACKUP_CONFIRM_TARGET:'wrong-host:5432/plan_backup' }, encoding: 'utf8', timeout: 2000 });
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/Set BACKUP_CONFIRM_TARGET/);
  const restore = new URL('restore.sh',base).pathname;
  const result2 = spawnSync('sh',[restore], { env: { PATH: process.env.PATH, DB_HOST:'db',DB_PASSWORD:'not-a-real-password',BACKUP_DB_PASSWORD:'also-not-real' }, encoding: 'utf8', timeout: 2000 });
  assert.notEqual(result2.status,0);
  assert.match(result2.stderr,/Explicit BACKUP_RESTORE_CONFIRM/);
});

test('backup scripts are POSIX-shell parseable', () => {
  for (const name of ['worker.sh','reclone.sh','restore.sh']) {
    const result = spawnSync('sh',['-n',new URL(name,base).pathname], { encoding:'utf8' });
    assert.equal(result.status,0,`${name}: ${result.stderr}`);
  }
});

test('Compose has no Swarm services and backup uses a separate PostgreSQL cluster', () => {
  const compose = readFileSync(join(base.pathname,'../compose.yml'),'utf8');
  assert.match(compose,/backup-db:/);
  assert.match(compose,/wal_level=logical/);
  assert.match(compose,/\/backup\/worker\.sh/);
  assert.doesNotMatch(compose,/docker stack deploy/);
});

// Guard the *deployment path*, not just the existence of an SQL file in a
// developer checkout. The backup container executes /backup/worker.sh from a
// read-only bind mount; the source bootstrap must be present in that mount.
test('backup bootstrap SQL is shipped, mounted and reachable by the worker and API build tests', () => {
  const sql = file('source.sql'); // ENOENT is a test failure if packaging omits it.
  const worker = file('worker.sh');
  const compose = readFileSync(new URL('../../compose.yml', import.meta.url), 'utf8');
  const apiDockerfile = readFileSync(new URL('../../api/Dockerfile', import.meta.url), 'utf8');
  const dockerignore = readFileSync(new URL('../../.dockerignore', import.meta.url), 'utf8');
  const gitignore = readFileSync(new URL('../../.gitignore', import.meta.url), 'utf8');
  const ignoreRules = gitignore.split(/\r?\n/).map(line => line.trim());
  const generalSqlIgnore = ignoreRules.lastIndexOf('*.sql');
  const bootstrapException = ignoreRules.lastIndexOf('!/backup/source.sql');
  assert.ok(bootstrapException > generalSqlIgnore, 'backup/source.sql must be tracked even though SQL exports are ignored');

  assert.match(worker, /psql\s+-X\s+-q\s+-v\s+ON_ERROR_STOP=1\s+-f\s+\/backup\/source\.sql/);
  assert.match(compose, /entrypoint:\s*\["\/bin\/sh",\s*"\/backup\/worker\.sh"\]/);
  assert.match(compose, /^\s*-\s*\.\/backup:\/backup:ro\s*$/m);
  assert.match(apiDockerfile, /^\s*COPY\s+backup\s+backup\s*$/m);
  assert.doesNotMatch(dockerignore, /^\s*\/?backup(?:\/\*\*|\/\*)?\s*$/m);

  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.backup_control\s*\(/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.backup_activity\s*\(/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.action_plan_backup_notify\(\)/);
  assert.match(sql, /INSERT INTO public\.backup_activity DEFAULT VALUES/);
  assert.match(sql, /CREATE TRIGGER action_plan_backup_change AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE/);
});

// backup/test/scripts.test.mjs reads ../compose.yml. Docker tests run inside
// /src, so this input must be copied in the shared `sources` stage *before*
// `FROM sources AS test`. Merely having it in the source checkout is not enough.
test('API Docker test stage includes the Compose file required by backup tests', () => {
  const dockerfile = readFileSync(new URL('../../api/Dockerfile', import.meta.url), 'utf8');
  const ignore = readFileSync(new URL('../../.dockerignore', import.meta.url), 'utf8');
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const parts = dockerfile.split(/^FROM\s+sources\s+AS\s+test\s*$/m);

  assert.equal(parts.length, 2, 'the API Dockerfile must define one test stage from sources');
  const sourcesStage = parts[0];
  assert.match(sourcesStage, /^WORKDIR\s+\/src\s*$/m);

  // Require the file as a COPY input, not merely a comment, test-stage COPY,
  // or a reference to a Compose command elsewhere in the Dockerfile.
  const copied = [...sourcesStage.matchAll(/^COPY\s+([^\n#]+)$/gm)].some(([, args]) => {
    const tokens = args.trim().split(/\s+/);
    return tokens.includes('compose.yml') && tokens.at(-1) === './';
  });
  assert.ok(copied, 'compose.yml must be copied into /src before the API test stage');
  assert.doesNotMatch(ignore, /^(?:\/?compose\.yml|\*\.yml|\*\.yaml)\s*$/m);

  assert.equal(pkg.scripts.test, 'npm run test:dev');
  assert.match(readFileSync(new URL('../../qa/dev-tests.mjs', import.meta.url), 'utf8'), /test:dev:backup/);
  assert.match(pkg.scripts['qa:prod:build'], /test:prod:unit/);
  assert.match(parts[1], /^RUN\s+npm run qa:prod:build/m);
});


test('read-only mounted reclone is invoked with POSIX sh in every recovery path', () => {
  const worker = file('worker.sh');
  assert.equal((worker.match(/if ! \/bin\/sh \/backup\/reclone\.sh; then/g) ?? []).length, 3);
  assert.doesNotMatch(worker, /if ! \/backup\/reclone\.sh; then/);
});

test('existing subscription is checked before announcing initialisation or changing backup state', () => {
  const worker = file('worker.sh');
  const setup = worker.slice(worker.indexOf('initialize_subscription() {'), worker.indexOf('stop_subscription() {'));
  assert.ok(setup.indexOf('SELECT count(*) FROM pg_subscription') >= 0);
  assert.ok(setup.indexOf('SELECT count(*) FROM pg_subscription') < setup.indexOf("log 'Initialising logical replication"));
  assert.ok(setup.indexOf('SELECT count(*) FROM pg_subscription') < setup.indexOf('set_state initializing'));
});
