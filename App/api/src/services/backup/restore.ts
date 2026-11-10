import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type { Client } from 'pg';
import { loadConfig } from '../../config/env.ts';
import { S3Store } from '../storage/s3.ts';
import { backupConnection, backupDestination, postgresEnvironment, postgresIdentity, runPostgres, verifyDestination } from './connections.ts';
import { BACKUP_CONTROL_LOCK, BACKUP_SCHEMA, BACKUP_WRITE_LOCK, ident, readCheckpoint, setupJournal, type BackupControl, type Checkpoint } from './journal.ts';
import { verifyObjectReferences } from './references.ts';
import { afterRestore, beforeRestore } from './restoreSql.ts';
import { sequencePositions, verifySchema } from './verify.ts';

interface RestoreState {
  confirmation: string;
  generation: number;
  checkpoint: string;
  source_checkpoint: string;
  applied_at: Date | null;
}

const selectRestore = `select confirmation, generation, checkpoint::text, source_checkpoint::text, applied_at
  from plan_backup.restore where singleton`;
const dumpOptions = ['-w', '--schema=public', '--no-owner', '--no-privileges'];
const confirmationPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

async function controlOf(source: Client, destination: string): Promise<BackupControl> {
  const control = (await source.query<BackupControl>('select * from plan_backup.control where singleton')).rows[0];
  if (!control || control.target !== destination) throw new Error('The confirmed destination does not match the configured backup');
  return control;
}

async function verifiedCheckpoint(source: Client, target: Client, control: BackupControl): Promise<Checkpoint> {
  const point = await readCheckpoint(target);
  const status = (await source.query<{ verified: boolean }>(`select last_success is not null and failure is null
    and generation=$1 and checkpoint=$2 as verified from plan_backup.status where singleton`, [point?.generation, point?.seq])).rows[0];
  if (!point || !status?.verified || point.source_id !== control.source_id || point.generation !== control.generation || point.schema_version !== BACKUP_SCHEMA)
    throw new Error('The selected backup checkpoint has not been verified');
  return point;
}

async function prepareRestore(source: Client, target: Client, control: BackupControl): Promise<void> {
  if (control.maintenance) throw new Error('A restore is already prepared. Inspect its status before continuing.');
  const point = await verifiedCheckpoint(source, target, control);
  await verifySchema(source, target);
  await sequencePositions(target);
  const confirmation = randomUUID();
  await source.query('begin');
  try {
    await source.query("set local lock_timeout = '15s'");
    await source.query('select pg_advisory_xact_lock($1)', [BACKUP_WRITE_LOCK]);
    const remaining = (await source.query<{ latest: string; count: string }>(`select coalesce(max(seq), $1)::text as latest,
      count(*)::text from plan_backup.batches where seq > $1::bigint`, [point.seq])).rows[0]!;
    await source.query(`insert into plan_backup.restore(singleton, confirmation, generation, checkpoint, source_checkpoint)
      values(true, $1, $2, $3, $4)`, [confirmation, point.generation, point.seq, remaining.latest]);
    await source.query('update plan_backup.control set maintenance=true where singleton');
    await source.query('commit');
    console.log(JSON.stringify({ state: 'prepared', confirmation, target: control.target, checkpoint: point.seq,
      verifiedAt: point.applied_at.toISOString(), primaryCheckpoint: remaining.latest, committedBatchesAfterCopy: remaining.count,
      impact: 'Accounts, plans and settings return to the selected checkpoint. Sessions and outstanding receipts expire.' }));
  } catch (error) {
    await source.query('rollback').catch(() => undefined);
    throw error;
  }
}

async function validateCandidate(candidate: Client, store: S3Store | null): Promise<void> {
  const status = (await candidate.query<{ valid: boolean }>(`select exists(select 1 from public.users where role='admin' and status='active')
    and not exists(select 1 from public.users where uid !~ '^[A-Za-z0-9]{64}$')
    and not exists(select 1 from public.users u join public.avatar_objects a on a.object_key=u.avatar_key where a.owner_uid <> u.uid)
    and not exists(select 1 from public.plans p left join public.users u on u.id=p.user_id
      where u.id is null or p.uid !~ '^[A-Za-z0-9]{64}$' or p.document::jsonb #>> '{plan,uid}' is distinct from p.uid
        or p.document::jsonb -> 'format' is distinct from '8'::jsonb) as valid`)).rows[0];
  if (!status?.valid) throw new Error('The candidate contains an invalid account or plan identity');
  await verifyObjectReferences(candidate, store);
}

async function requireDrainedApi(source: Client): Promise<void> {
  const api = (await source.query<{ connected: boolean }>(`select exists(select 1 from pg_stat_activity
    where datname = current_database() and application_name = 'action-plan-api') as connected`)).rows[0];
  if (api?.connected) throw new Error('Drain and stop every API replica before applying or resuming the restore');
}

async function hashFile(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const data of createReadStream(file)) hash.update(data);
  return hash.digest('hex');
}

async function syncDirectory(path: string): Promise<void> {
  const directory = await open(path, 'r');
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function applyRestore(source: Client, target: Client, control: BackupControl, state: RestoreState, returnDirectory: string): Promise<void> {
  if (state.applied_at) throw new Error('This restore already committed. Verify the primary before resuming traffic.');
  await requireDrainedApi(source);
  const point = await verifiedCheckpoint(source, target, control);
  if (point.generation !== state.generation || point.seq !== state.checkpoint) throw new Error('The prepared checkpoint changed');
  const cfg = loadConfig();
  const destination = backupDestination(cfg.db, process.env);
  const sourceEnv = postgresEnvironment(cfg.db, process.env['BACKUP_SOURCE_SSLMODE']);
  const targetEnv = postgresEnvironment(destination.target, destination.sslMode);
  const stageName = `plan_restore_${randomBytes(12).toString('hex')}`;
  const stageEnv = { ...targetEnv, PGDATABASE: stageName };
  const stage = backupConnection({ ...destination.target, database: stageName }, 'action-plan-restore-candidate');
  const store = cfg.s3 ? new S3Store(cfg.s3) : null;
  const directory = await mkdtemp(join(tmpdir(), 'action-plan-restore-'));
  let staged = false;
  try {
    const dump = join(directory, 'verified.dump');
    const data = join(directory, 'verified-data.sql');
    await target.query('begin isolation level repeatable read read only');
    try {
      const saved = await readCheckpoint(target);
      if (!saved || saved.seq !== point.seq || saved.generation !== point.generation || saved.source_id !== point.source_id) throw new Error('The verified copy changed');
      const snapshot = (await target.query<{ snapshot: string }>('select pg_export_snapshot() as snapshot')).rows[0]!.snapshot;
      await runPostgres('pg_dump', [...dumpOptions, '--format=custom', '--snapshot', snapshot, '--file', dump], targetEnv);
    } finally {
      await target.query('rollback');
    }
    await target.query(`create database ${ident(stageName)} template template0`);
    staged = true;
    await stage.connect();
    const [stageIdentity, backupIdentity] = await Promise.all([postgresIdentity(stage), postgresIdentity(target)]);
    if (stageIdentity.system !== backupIdentity.system || stageIdentity.database !== stageName) throw new Error('Could not verify the isolated restore candidate');
    await stage.query(setupJournal);
    await runPostgres('pg_restore', ['-w', '--no-owner', '--no-privileges', '--single-transaction', '--dbname', stageName, dump], stageEnv);
    await verifySchema(source, stage);
    await validateCandidate(stage, store);
    const stagedSequences = await sequencePositions(stage);
    const currentSequences = new Map((await sequencePositions(source)).map(({ sequence, next }) => [sequence, next]));
    if (stagedSequences.length !== currentSequences.size || stagedSequences.some(({ sequence }) => !currentSequences.has(sequence)))
      throw new Error('The candidate sequence catalog does not match the primary');
    const positions = stagedSequences.map(({ sequence, next }) => {
      const current = currentSequences.get(sequence)!;
      return { sequence, next: BigInt(current) > BigInt(next) ? current : next };
    });
    await runPostgres('pg_dump', [...dumpOptions, '--data-only', '--file', data], stageEnv);
    // The primary can contain damaged data. Save it as a return point and validate the replacement.
    const returnPoint = await mkdtemp(join(resolve(returnDirectory), 'plan-v8-before-'));
    const previous = join(returnPoint, 'primary.dump');
    const identity = await postgresIdentity(source);
    let digest: string;
    try {
      await runPostgres('pg_dump', [...dumpOptions, '--format=custom', '--file', previous], sourceEnv);
      await chmod(previous, 0o600);
      digest = await hashFile(previous);
      await writeFile(join(returnPoint, 'manifest.json'), JSON.stringify({ restoreId: state.confirmation, source: identity,
        backupCheckpoint: state.checkpoint, primaryCheckpoint: state.source_checkpoint, dump: basename(previous), sha256: digest }) + '\n', { mode: 0o600, flag: 'wx', flush: true });
      await syncDirectory(returnPoint);
      await syncDirectory(resolve(returnDirectory));
    } catch (error) {
      await rm(returnPoint, { recursive: true, force: true });
      throw error;
    }
    const script = { confirmation: state.confirmation, checkpoint: state.checkpoint, source: identity, positions };
    const before = join(directory, 'before.sql');
    const after = join(directory, 'after.sql');
    await writeFile(before, beforeRestore(script), { mode: 0o600 });
    await writeFile(after, afterRestore(script), { mode: 0o600 });
    console.log(JSON.stringify({ state: 'return-point', directory: returnPoint, sha256: digest }));
    await runPostgres('psql', ['-q', '-X', '-w', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-f', before, '-f', data, '-f', after], sourceEnv);
    console.log(JSON.stringify({ state: 'applied', checkpoint: state.checkpoint, confirmation: state.confirmation, traffic: 'paused' }));
  } finally {
    await stage.end().catch(() => undefined);
    if (staged) await target.query(`drop database ${ident(stageName)} with (force)`).catch(() => console.error(`Remove the isolated candidate ${stageName} after checking its identity.`));
    await rm(directory, { recursive: true, force: true });
  }
}

async function leaveMaintenance(source: Client, state: RestoreState, action: 'resume' | 'cancel'): Promise<void> {
  if (action === 'resume') {
    await requireDrainedApi(source);
    const cfg = loadConfig();
    await validateCandidate(source, cfg.s3 ? new S3Store(cfg.s3) : null);
    await sequencePositions(source);
  }
  await source.query('begin');
  try {
    await source.query("set local lock_timeout = '15s'");
    const condition = action === 'resume' ? 'is not null' : 'is null';
    const removed = await source.query(`delete from plan_backup.restore where singleton and confirmation=$1 and applied_at ${condition}`, [state.confirmation]);
    if (removed.rowCount !== 1) throw new Error(action === 'cancel' ? 'An applied restore cannot be cancelled' : 'Apply and verify the prepared restore first');
    await source.query('update plan_backup.control set maintenance=false where singleton');
    await source.query('commit');
    console.log(JSON.stringify({ state: action === 'resume' ? 'resumed' : 'cancelled', traffic: 'open' }));
  } catch (error) {
    await source.query('rollback').catch(() => undefined);
    throw error;
  }
}

export async function runRestore(args: string[]): Promise<void> {
  const [action, confirmation, returnDirectory, ...extra] = args;
  if (extra.length || action === 'apply' && (!confirmation || !returnDirectory) ||
      (action === 'cancel' || action === 'resume' || action === 'release') && (!confirmation || returnDirectory) ||
      (action === 'prepare' || action === 'status') && confirmation ||
      !['prepare', 'status', 'apply', 'cancel', 'resume', 'release'].includes(action ?? '') ||
      confirmation && !confirmationPattern.test(confirmation)) {
    throw new Error('Usage: backup:restore prepare|status, apply <confirmation> <return-directory>, or cancel|resume|release <confirmation>');
  }
  const cfg = loadConfig();
  const destination = backupDestination(cfg.db, process.env);
  const source = backupConnection(cfg.db, 'action-plan-restore');
  const target = backupConnection(destination.target, 'action-plan-restore-source');
  try {
    await source.connect();
    if (!(await source.query<{ configured: boolean }>("select to_regclass('plan_backup.control') is not null as configured")).rows[0]?.configured)
      throw new Error('Start and verify the backup before restoring');
    if (!(await source.query<{ locked: boolean }>('select pg_try_advisory_lock($1) as locked', [BACKUP_CONTROL_LOCK])).rows[0]?.locked)
      throw new Error('A backup or restore is running. Try again shortly.');
    const control = await controlOf(source, destination.name);
    const state = (await source.query<RestoreState>(selectRestore)).rows[0];
    if (action === 'status') {
      console.log(JSON.stringify(state ? { ...state, state: state.applied_at ? 'applied' : 'prepared', target: control.target } : { state: 'idle' }));
      return;
    }
    if (action === 'release') {
      if (state || control.maintenance) throw new Error('Finish the active restore before releasing a return point');
      const released = await source.query('delete from plan_backup.return_objects where restore_id=$1', [confirmation]);
      console.log(JSON.stringify({ state: 'released', objects: released.rowCount }));
      return;
    }
    if (!control.enabled) throw new Error('Database restoration requires an enabled backup');
    if (action === 'cancel' || action === 'resume') {
      if (!control.maintenance || !state || state.confirmation !== confirmation) throw new Error('The restore confirmation does not match');
      await leaveMaintenance(source, state, action);
      return;
    }
    await target.connect();
    await verifyDestination(source, target, destination.target.database);
    if (action === 'prepare') return await prepareRestore(source, target, control);
    if (!control.maintenance || !state || state.confirmation !== confirmation || !returnDirectory) throw new Error('The restore confirmation does not match');
    await applyRestore(source, target, control, state, returnDirectory);
  } catch (error) {
    if (error instanceof Error && 'code' in error) throw new Error('Restore could not verify or update PostgreSQL or S3. Check service health and restore status.');
    throw error;
  } finally {
    await Promise.allSettled([source.end(), target.end()]);
  }
}
