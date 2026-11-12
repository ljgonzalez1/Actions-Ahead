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
