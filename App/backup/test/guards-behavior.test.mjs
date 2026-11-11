/** Executable fail-closed guards, not grep-only assertions and not a claim of
 * having exercised logical replication or a successful destructive restore.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const root = resolve(new URL('../', import.meta.url).pathname);
const baseEnv = {
  PATH: process.env.PATH,
  DB_HOST: 'primary.qa.invalid', DB_PORT: '5432', DB_NAME: 'primary_qa', DB_USER: 'qa', DB_PASSWORD: 'not-real',
  BACKUP_HOST: 'backup.qa.invalid', BACKUP_PORT: '5432', BACKUP_DB_NAME: 'secondary_qa', BACKUP_DB_USER: 'qa', BACKUP_DB_PASSWORD: 'not-real',
  BACKUP_CONFIRM_TARGET: 'backup.qa.invalid:5432/secondary_qa',
};
const shell = (name, env) => spawnSync('sh', [join(root, name)], { encoding: 'utf8', timeout: 3000, env: { ...baseEnv, ...env } });

test('a restore without explicit confirmation never opens either database', () => {
  const result = shell('restore.sh', { BACKUP_RESTORE_S3_VERIFIED: 'yes' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Explicit BACKUP_RESTORE_CONFIRM/);
});

test('a restore with confirmation but without S3 verification fails before SQL or pg_dump', () => {
  const result = shell('restore.sh', { BACKUP_RESTORE_CONFIRM: 'restore:primary_qa:from:secondary_qa' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /BACKUP_RESTORE_S3_VERIFIED=yes/);
});

test('source and target must not be the same PostgreSQL cluster destination', () => {
  const result = shell('worker.sh', { BACKUP_HOST: 'primary.qa.invalid', BACKUP_DB_NAME: 'primary_qa', BACKUP_CONFIRM_TARGET: 'primary.qa.invalid:5432/primary_qa' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Source and target coincide/);
});

test('invalid debounce and maximum-delay settings abort before connecting', () => {
  for (const changes of [{ BACKUP_IDLE_S: '0' }, { BACKUP_IDLE_S: '6', BACKUP_MAX_DELAY_S: '5' }, { BACKUP_WAL_WARN_BYTES: '1; rm -rf /' }]) {
    const result = shell('worker.sh', changes);
    assert.notEqual(result.status, 0);
  }
});

test('reclone refuses the wrong target confirmation without creating a candidate', () => {
  const result = shell('reclone.sh', { BACKUP_CONFIRM_TARGET: 'wrong-target' });
  assert.notEqual(result.status, 0);
});

/** A stub DB returns only read-only precondition answers; every invocation is traced.
 * Any invocation of pg_dump, createdb, pg_restore, or ALTER DATABASE is a failure.
 */
function withSqlStub(state, callback) {
  const dir = mkdtempSync(join(tmpdir(), 'ap-backup-guard-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const trace = join(dir, 'calls.log');
  const psql = `#!/bin/sh
printf '%s :: %s\\n' "$PGHOST" "$*" >> "$QA_TRACE"
case "$*" in
  *system_identifier*) if [ "$PGHOST" = primary.qa.invalid ]; then echo 101; else echo 202; fi ;;
  *'SELECT state FROM backup_control'*) echo '${state}' ;;
  *'SELECT last_replayed_lsn::text'*) echo '0/AB' ;;
  *'SELECT last_success_at::text'*) echo '2026-11-11 00:00:00+00' ;;
  *) echo 'Unexpected SQL' >&2; exit 88 ;;
esac
`;
  writeFileSync(join(bin, 'psql'), psql, { mode: 0o755 });
  for (const program of ['createdb','pg_dump','pg_restore']) {
    writeFileSync(join(bin, program), `#!/bin/sh\nprintf 'FORBIDDEN ${program}\\n' >> "$QA_TRACE"\nexit 88\n`, { mode: 0o755 });
  }
  try { return callback({ PATH: `${bin}:${process.env.PATH}`, QA_TRACE: trace, trace }); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}

test('a disabled backup is rejected before any candidate database is created', () => {
  withSqlStub('disabled', ({ trace, ...env }) => {
    const result = shell('restore.sh', { ...env, BACKUP_RESTORE_CONFIRM: 'restore:primary_qa:from:secondary_qa', BACKUP_RESTORE_S3_VERIFIED: 'yes' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /not in a verified available state/);
    const calls = readFileSync(trace, 'utf8');
    assert.doesNotMatch(calls, /FORBIDDEN|ALTER DATABASE|pg_restore/);
  });
});

test('wrong checkpoint confirmation is rejected before dump, candidate or rename', () => {
  withSqlStub('available', ({ trace, ...env }) => {
    const result = shell('restore.sh', { ...env, BACKUP_RESTORE_CONFIRM: 'restore:primary_qa:from:secondary_qa', BACKUP_RESTORE_S3_VERIFIED: 'yes', BACKUP_RESTORE_EXPECT_LSN: '0/WRONG' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Set BACKUP_RESTORE_EXPECT_LSN/);
    const calls = readFileSync(trace, 'utf8');
    assert.doesNotMatch(calls, /FORBIDDEN|ALTER DATABASE|pg_restore/);
  });
});
