import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type pg from 'pg';
import { log } from '../../bootstrap.ts';
import { loadConfig } from '../../config/env.ts';
import { connect } from '../../db/connection.ts';
import { SmtpSettings } from '../smtpSettings.ts';
import { backupConnection, backupDestination, backupInteger, postgresEnvironment, postgresIdentity, runPostgres, verifyDestination } from './connections.ts';
import { BACKUP_CONTROL_LOCK, BACKUP_SCHEMA, BACKUP_TARGET_LOCK, BACKUP_WORKER_LOCK, installBackupTriggers, literal, readCheckpoint, setupDestination, setupJournal, tableName, transientBackupTables, type BackupControl, type Checkpoint } from './journal.ts';
import { copyObjectReferences } from './references.ts';
import { applyJournalEvent, ReplayError, type JournalEvent } from './replay.ts';
import { sequencePositions, verifySchema } from './verify.ts';

const POLL_MS = 1000;
const COMMITS_PER_BATCH = 128;
const NOTIFY_MS = 6 * 60 * 60 * 1000;

interface Status { last_success: Date | null; notice_interval: number; interval: number }

async function clone(
  source: pg.Client,
  target: pg.Client,
  sourceEnv: NodeJS.ProcessEnv,
  targetEnv: NodeJS.ProcessEnv,
  control: BackupControl,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'action-plan-backup-'));
  const dump = join(dir, 'snapshot.dump');
  const restore = join(dir, 'restore.sql');
  try {
    await source.query('begin isolation level repeatable read read only');
    let cut: { snapshot: string; seq: string };
    try {
      const r = await source.query<typeof cut>(`select pg_export_snapshot() as snapshot,
        greatest(coalesce((select max(seq) from plan_backup.batches), 0),
                 (select checkpoint from plan_backup.status where singleton))::text as seq`);
      cut = r.rows[0]!;
      const excludeData = [...transientBackupTables].map((table) => `--exclude-table-data=${tableName(table)}`);
      await runPostgres('pg_dump', ['-w', '--format=custom', '--schema=public', ...excludeData, '--no-owner', '--no-privileges', '--snapshot', cut.snapshot, '--file', dump], sourceEnv);
    } finally {
      await source.query('rollback');
    }
    await runPostgres('pg_restore', ['--no-owner', '--no-privileges', '--clean', '--if-exists', '--file', restore, dump]);
    const identity = await postgresIdentity(target);
    const guard = join(dir, 'guard.sql');
    await writeFile(guard, `do $$ begin
      if current_database() <> ${literal(identity.database)} or pg_is_in_recovery() or
        (select system_identifier::text from pg_control_system()) <> ${literal(identity.system)} then
        raise exception 'Backup destination changed';
      end if;
    end $$;`, { mode: 0o600 });
    const record = join(dir, 'checkpoint.sql');
    // Only an opaque generated identifier and PostgreSQL integer values go into this script.
    if (!/^[a-f0-9-]{36}$/.test(control.source_id) || !/^\d+$/.test(cut.seq) || !Number.isInteger(control.generation)) throw new Error('Invalid checkpoint');
    await writeFile(record, `
      insert into plan_backup.checkpoint(singleton, source_id, schema_version, generation, seq)
      values (true, '${control.source_id}', ${BACKUP_SCHEMA}, ${control.generation}, ${cut.seq})
      on conflict (singleton) do update set source_id=excluded.source_id, schema_version=excluded.schema_version,
        generation=excluded.generation, seq=excluded.seq, applied_at=clock_timestamp();
    `, { mode: 0o600 });
    await runPostgres('psql', ['-q', '-X', '-w', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', guard, '-f', restore, '-f', record], targetEnv);
    await verifySchema(source, target);
    await sequencePositions(target);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function applyCommits(source: pg.Client, target: pg.Client, base: Checkpoint, cutoff: string): Promise<string> {
  await verifySchema(source, target);
  const batches = await source.query<{ seq: string; tx: string }>(
    'select seq::text as seq, tx::text as tx from plan_backup.batches where seq > $1::bigint and seq <= $2::bigint order by plan_backup.batches.seq limit $3',
    [base.seq, cutoff, COMMITS_PER_BATCH],
  );
  let through = base.seq;
  if (!batches.rows.length) return through;
  await target.query('begin');
  try {
    await target.query('set local action_plan.restore = \'on\'');
    for (const batch of batches.rows) {
      let last = '0';
      while (true) {
        const events = await source.query<JournalEvent & { id: string }>(
          `select id::text as id, relation, action, old_key::text, new_row::text
           from plan_backup.events where tx=$1::xid8 and id > $2::bigint order by plan_backup.events.id limit 32`, [batch.tx, last],
        );
        for (const event of events.rows) {
          try {
            await applyJournalEvent(target, event);
          } catch (error) {
            if (error instanceof ReplayError) throw new ReplayError(error.relation, error.action, error.sqlState, batch.seq);
            throw error;
          }
          last = event.id;
        }
        if (events.rows.length < 32) break;
      }
      through = batch.seq;
    }
    await sequencePositions(target, true);
    const changed = await target.query(
      'update plan_backup.checkpoint set seq=$1, applied_at=clock_timestamp() where singleton and seq=$2 and generation=$3',
      [through, base.seq, base.generation],
    );
    if (changed.rowCount !== 1) throw new Error('The backup checkpoint changed');
    await target.query('commit');
    return through;
  } catch (error) {
    await target.query('rollback').catch(() => undefined);
    throw error;
  }
}

async function reportSuccess(source: pg.Client, target: pg.Client, cursor: Checkpoint): Promise<void> {
  await source.query('begin');
  try {
    const updated = await source.query(`update plan_backup.status set generation=$1, checkpoint=$2, last_success=clock_timestamp(),
      blocked_since=null, failure=null, failure_batch=null, notice_interval=-1
      where singleton and (generation is distinct from $1 or checkpoint is distinct from $2 or failure is not null)`, [cursor.generation, cursor.seq]);
    if (updated.rowCount) await copyObjectReferences(source, target);
    // Only the verified destination can move this durable boundary. Limit cleanup per cycle.
    await source.query(`delete from plan_backup.batches where tx in
      (select tx from plan_backup.batches where seq <= $1 order by seq limit $2)`, [cursor.seq, COMMITS_PER_BATCH]);
    await source.query('commit');
  } catch (error) {
    await source.query('rollback').catch(() => undefined);
    throw error;
  }
}

function diagnostic(error: unknown): string {
  return error instanceof ReplayError ? `${error.relation} ${error.action} (${error.sqlState})` : 'Database, snapshot or checkpoint verification failed';
}

async function reportFailure(source: pg.Client, batch: string, error: unknown, smtp: SmtpSettings): Promise<void> {
  batch = error instanceof ReplayError && error.batch ? error.batch : batch;
  const message = diagnostic(error);
  const result = await source.query<Status>(`update plan_backup.status set blocked_since=coalesce(blocked_since, clock_timestamp()), failure=$1,
    failure_batch=$2 where singleton returning last_success, notice_interval,
    greatest(0, floor(extract(epoch from clock_timestamp()-blocked_since) * 1000 / $3::bigint))::int as interval`, [message, batch, NOTIFY_MS]);
  const status = result.rows[0];
  if (!status) return;
  const interval = status.interval;
  if (interval <= status.notice_interval || !await smtp.enabled()) return;
  const admin = await smtp.adminEmail();
  if (!admin) return;
  // Reserve one submission per interval. An ambiguous SMTP response is never retried.
  const claimed = await source.query('update plan_backup.status set notice_interval=$1 where singleton and notice_interval < $1 and blocked_since is not null', [interval]);
  if (claimed.rowCount !== 1) return;
  const since = status.last_success?.toISOString() ?? 'no verified copy';
  const body = `The database backup is blocked at batch ${batch}. ${message}. Last successful copy: ${since}.`;
  const notice = await smtp.deliver({ to: admin, subject: 'Action Plan database backup is blocked', text: body, html: `<p>${body}</p>` }, 'backup-blocked', undefined, 0);
  if (notice.disabled) await source.query('update plan_backup.status set notice_interval=$1 where singleton and notice_interval=$2', [status.notice_interval, interval]);
}

export async function runBackup(): Promise<void> {
  const env = process.env;
  const cfg = loadConfig(env);
  const destination = backupDestination(cfg.db, env);
  const idleMs = backupInteger(env['BACKUP_IDLE_S'], 5, 1, 3600) * 1000;
  const sourceEnv = postgresEnvironment(cfg.db, env['BACKUP_SOURCE_SSLMODE']);
  const targetEnv = postgresEnvironment(destination.target, destination.sslMode);
  const stop = new AbortController();
  process.once('SIGTERM', () => stop.abort());
  process.once('SIGINT', () => stop.abort());
  const db = connect(cfg.db, 'action-plan-backup-smtp');
  const smtp = new SmtpSettings(db, cfg, log);
  try {
    while (!stop.signal.aborted) {
      const source = backupConnection(cfg.db, 'action-plan-backup');
      const target = backupConnection(destination.target, 'action-plan-backup-destination');
      let targetConnected = false;
      let verified = '';
      try {
        await source.connect();
        if (!(await source.query('select pg_try_advisory_lock($1) as locked', [BACKUP_WORKER_LOCK])).rows[0]?.['locked']) throw new Error('Another backup worker is active');
        await source.query('select pg_advisory_lock($1)', [BACKUP_CONTROL_LOCK]);
        try {
          await source.query(setupJournal);
          await installBackupTriggers(source);
          await source.query('insert into plan_backup.control(singleton, target, source_id) values (true, $1, $2) on conflict do nothing', [destination.name, randomUUID()]);
        } finally {
          await source.query('select pg_advisory_unlock($1)', [BACKUP_CONTROL_LOCK]);
        }
        let observed = '';
        let idleSince = performance.now();
        while (!stop.signal.aborted) {
          await source.query('select pg_advisory_lock($1)', [BACKUP_CONTROL_LOCK]);
          let latest = '0';
          try {
            const control = (await source.query<BackupControl>('select * from plan_backup.control where singleton')).rows[0]!;
            if (control.enabled && !control.maintenance) {
              if (control.target !== destination.name) throw new Error('The configured backup destination changed');
              const high = (await source.query<{ seq: string }>(`select greatest(coalesce(max(seq),0),
                (select checkpoint from plan_backup.status where singleton))::text as seq from plan_backup.batches`)).rows[0]!;
              latest = high.seq;
              if (latest !== observed) {
                observed = latest;
                idleSince = performance.now();
              }
              if (!targetConnected) {
                await target.connect();
                targetConnected = true;
                await verifyDestination(source, target, destination.target.database);
                if (!(await target.query('select pg_try_advisory_lock($1) as locked', [BACKUP_TARGET_LOCK])).rows[0]?.['locked']) throw new Error('The backup destination is already locked');
                await target.query(setupJournal);
                await target.query(setupDestination);
              }
              let saved = await readCheckpoint(target);
              if (saved && (saved.source_id !== control.source_id || saved.schema_version !== BACKUP_SCHEMA))
                throw new ReplayError('checkpoint', 'compare', 'wrong-source');
              if (!saved && (await target.query("select count(*)::int as n from pg_tables where schemaname='public'")).rows[0]?.['n'] !== 0)
                throw new ReplayError('public', 'clone', 'not-empty');
              if (!saved || saved.generation !== control.generation) {
                await clone(source, target, sourceEnv, targetEnv, control);
                saved = await readCheckpoint(target);
                if (!saved) throw new Error('The snapshot checkpoint is missing');
              }
              if (BigInt(saved.seq) < BigInt(latest) && performance.now() - idleSince >= idleMs) {
                saved = { ...saved, seq: await applyCommits(source, target, saved, latest) };
              }
              const key = `${saved.generation}:${saved.seq}`;
              if (verified !== key) {
                await verifySchema(source, target);
                await sequencePositions(target);
                verified = key;
              }
              await reportSuccess(source, target, saved);
            }
          } catch (error) {
            await reportFailure(source, latest, error, smtp);
            log.warn(`Backup paused at checkpoint ${latest}. ${diagnostic(error)}`);
            throw error;
          } finally {
            await source.query('select pg_advisory_unlock($1)', [BACKUP_CONTROL_LOCK]).catch(() => undefined);
          }
          await delay(POLL_MS, undefined, { signal: stop.signal });
        }
      } catch (error) {
        if (!stop.signal.aborted) log.warn(diagnostic(error));
        if (!stop.signal.aborted) await delay(idleMs, undefined, { signal: stop.signal }).catch(() => undefined);
      } finally {
        await Promise.allSettled([source.end(), target.end()]);
      }
    }
  } finally {
    await db.close();
  }
}
