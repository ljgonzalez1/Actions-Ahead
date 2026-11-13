import { DATABASE } from '@plan/config';
import type { Client } from 'pg';
import { TABLES } from '../../db/schema.ts';

export const BACKUP_WORKER_LOCK = 8018520;
export const BACKUP_WRITE_LOCK = 8018521;
export const BACKUP_CONTROL_LOCK = 8018522;
export const BACKUP_TARGET_LOCK = 8018523;
export const BACKUP_SCHEMA = 1;

export const setupJournal = `
create schema if not exists plan_backup;
create table if not exists plan_backup.control (
  singleton boolean primary key check (singleton),
  enabled boolean not null default true,
  generation integer not null default 1,
  target text not null,
  source_id text not null,
  maintenance boolean not null default false
);
create table if not exists plan_backup.status (
  singleton boolean primary key check (singleton),
  generation integer not null default 0,
  checkpoint bigint not null default 0,
  last_success timestamptz,
  blocked_since timestamptz,
  failure text,
  failure_batch bigint,
  notice_interval integer not null default -1
);
insert into plan_backup.status(singleton) values (true) on conflict do nothing;
create table if not exists plan_backup.restore (
  singleton boolean primary key check (singleton),
  confirmation uuid not null,
  generation integer not null,
  checkpoint bigint not null,
  source_checkpoint bigint not null,
  applied_at timestamptz
);
create table if not exists plan_backup.objects (key text primary key);
create table if not exists plan_backup.return_objects (
  restore_id uuid not null,
  key text not null,
  primary key (restore_id, key)
);
create table if not exists plan_backup.batches (
  tx xid8 primary key,
  seq bigint unique,
  committed_at timestamptz
);
create table if not exists plan_backup.events (
  id bigint generated always as identity primary key,
  tx xid8 not null references plan_backup.batches(tx) on delete cascade,
  relation text not null,
  action text not null,
  old_key jsonb,
  new_row jsonb
);
create index if not exists plan_backup_events_tx on plan_backup.events(tx, id);
create table if not exists plan_backup.object_events (
  tx xid8 not null references plan_backup.batches(tx) on delete cascade,
  key text not null,
  primary key (key, tx)
);

-- Assign the public checkpoint only under this transaction lock. The lock is released
-- after commit or rollback, and the worker never sees any rows from a rollback.
create sequence if not exists plan_backup.commit_sequence;
create or replace function plan_backup.finish_batch() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  perform pg_advisory_xact_lock(${BACKUP_WORKER_LOCK + 10});
  update plan_backup.batches
     set seq = nextval('plan_backup.commit_sequence'), committed_at = clock_timestamp()
   where tx = new.tx;
  return null;
end;
$$;
drop trigger if exists plan_backup_finish on plan_backup.batches;
create constraint trigger plan_backup_finish after insert on plan_backup.batches
  deferrable initially deferred for each row execute function plan_backup.finish_batch();

create or replace function plan_backup.guard_write() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if current_setting('action_plan.restore', true) = 'on' then return null; end if;
  if not pg_try_advisory_xact_lock_shared(${BACKUP_WRITE_LOCK}) or
     (select maintenance from plan_backup.control where singleton for share) then
    raise exception 'Plan database is in maintenance' using errcode = '57P03';
  end if;
  return null;
end;
$$;

create or replace function plan_backup.capture() returns trigger
language plpgsql set search_path = pg_catalog as $$
declare
  source_tx xid8;
  old_key jsonb;
  old_row jsonb;
  new_row jsonb;
begin
  if current_setting('action_plan.restore', true) = 'on' or
     (select enabled from plan_backup.control where singleton for share) is distinct from true then
    return null;
  end if;
  source_tx := pg_current_xact_id();
  insert into plan_backup.batches(tx) values (source_tx) on conflict (tx) do nothing;
  if tg_op in ('DELETE', 'UPDATE') then
    old_row := to_jsonb(old);
    select jsonb_object_agg(key, old_row->key) into old_key from unnest(tg_argv) keys(key);
  end if;
  if tg_op in ('INSERT', 'UPDATE') then new_row := to_jsonb(new); end if;
  insert into plan_backup.events(tx, relation, action, old_key, new_row)
  values (source_tx, tg_table_name, tg_op, old_key, new_row);
  if tg_table_name in ('attachments', 'users') then
    insert into plan_backup.object_events(tx, key)
      select source_tx, key from unnest(array[
        old_row->>'object_key', old_row->>'thumb_key', old_row->>'avatar_key',
        new_row->>'object_key', new_row->>'thumb_key', new_row->>'avatar_key'
      ]) keys(key) where key is not null on conflict do nothing;
  end if;
  return null;
end;
$$;
`;

export const setupDestination = `
create schema if not exists plan_backup;
create table if not exists plan_backup.checkpoint (
  singleton boolean primary key check (singleton),
  source_id text not null,
  schema_version integer not null,
  generation integer not null,
  seq bigint not null,
  applied_at timestamptz not null default clock_timestamp()
);
`;

export interface BackupControl {
  enabled: boolean;
  generation: number;
  source_id: string;
  target: string;
  maintenance: boolean;
}

export interface Checkpoint {
  generation: number;
  source_id: string;
  schema_version: number;
  seq: string;
  applied_at: Date;
}

export async function readCheckpoint(client: Client): Promise<Checkpoint | undefined> {
  return (await client.query<Checkpoint>(`select generation, source_id, schema_version, seq::text, applied_at
    from plan_backup.checkpoint where singleton`)).rows[0];
}

/** Quoted identifiers and literals come from the application's schema or PostgreSQL catalogs. */
export const ident = (name: string) => '"' + name.replaceAll('"', '""') + '"';
export const literal = (value: string) => "E'" + value.replaceAll('\\', '\\\\').replaceAll("'", "''") + "'";
export const tableName = (name: string) => 'public.' + ident(name);

export const backupSchemaTables = new Map([
  ...TABLES.map((table) => [table.name, table.primaryKey] as const),
  [DATABASE.migrationTable, ['name']] as const,
  [DATABASE.migrationLockTable, ['id']] as const,
]);
export const transientBackupTables = new Set(['upload_preview_pages']);
export const backupTables = new Map([...backupSchemaTables].filter(([name]) => !transientBackupTables.has(name)));

export async function installBackupTriggers(client: Client): Promise<void> {
  await client.query('begin');
  try {
    await client.query("set local lock_timeout = '10s'");
    for (const [name, primaryKey] of backupTables) {
      const table = tableName(name);
      const triggers = await client.query<{ tgname: string }>(
        "select tgname from pg_trigger where tgrelid = $1::regclass and tgname in ('plan_backup_guard', 'plan_backup_capture', 'plan_backup_truncate')", [table],
      );
      const exists = new Set(triggers.rows.map((row) => row.tgname));
      if (!exists.has('plan_backup_guard')) {
        await client.query(`create trigger plan_backup_guard before insert or update or delete or truncate on ${table}
          for each statement execute function plan_backup.guard_write()`);
      }
      if (!exists.has('plan_backup_capture')) {
        await client.query(`create trigger plan_backup_capture after insert or update or delete on ${table}
          for each row execute function plan_backup.capture(${primaryKey.map(literal).join(', ')})`);
      }
      if (!exists.has('plan_backup_truncate')) {
        await client.query(`create trigger plan_backup_truncate after truncate on ${table}
          for each statement execute function plan_backup.capture()`);
      }
    }
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  }
}
