import { sql, type Transaction } from 'kysely';
import type { Client } from 'pg';
import type { Db } from '../../db/connection.ts';
import type { Database } from '../../db/schema.ts';
import type { Q } from '../../db/util.ts';
import type { ObjectStore } from '../storage/objectStore.ts';
import { BACKUP_CONTROL_LOCK } from './journal.ts';

/** Physical object references in a live database or a database copy. */
export const objectReferences = `select a.object_key as key, u.uid as owner, a.stored_size::text as size
  from public.attachments a left join public.users u on u.id = a.user_id
  union all select a.thumb_key, u.uid, null from public.attachments a left join public.users u on u.id = a.user_id where a.thumb_key is not null
  union all select u.avatar_key, u.uid, null from public.users u where u.avatar_key is not null`;

export async function copyObjectReferences(source: Client, target: Client): Promise<void> {
  const keys = (await target.query<{ key: string }>(`select distinct key from (${objectReferences}) refs`)).rows.map(({ key }) => key);
  await source.query('delete from plan_backup.objects');
  for (let i = 0; i < keys.length; i += 1000)
    await source.query('insert into plan_backup.objects(key) select unnest($1::text[])', [keys.slice(i, i + 1000)]);
}

export async function verifyObjectReferences(candidate: Client, store: ObjectStore | null): Promise<void> {
  const refs = (await candidate.query<{ key: string; owner: string | null; size: string | null }>(objectReferences)).rows;
  if (!refs.length) return;
  if (!store) throw new Error('Configure the object store before restoring file references');
  const objects = new Map((await store.list('users/')).map(({ key, size }) => [key, size]));
  for (const { key, owner, size } of refs) {
    if (!owner || !/^[A-Za-z0-9]{64}$/.test(owner) || !key.startsWith(`users/${owner}/`)) throw new Error('The copy contains an invalid object owner');
    const storedSize = objects.get(key);
    if (storedSize === undefined || size !== null && BigInt(storedSize) !== BigInt(size)) throw new Error('The copy references missing or incomplete S3 objects');
  }
}

export const avatarObject = (key: string): boolean => /^users\/[A-Za-z0-9]{64}\/avatars\//.test(key);

async function backupGuardExists(q: Q): Promise<boolean> {
  const r = await sql<{ configured: boolean }>`select to_regclass('plan_backup.control') is not null as configured`.execute(q);
  return r.rows[0]?.configured ?? false;
}

export async function backupMaintenance(q: Q): Promise<boolean> {
  if (!await backupGuardExists(q)) return false;
  return (await sql<{ maintenance: boolean }>`select maintenance from plan_backup.control where singleton`.execute(q)).rows[0]?.maintenance ?? false;
}

/** In-progress or interrupted clone and restore operations retain all objects until verified. */
export async function retainBackupObjects(q: Q): Promise<boolean> {
  if (!await backupGuardExists(q)) return false;
  return (await sql<{ retain: boolean }>`select c.maintenance or (c.enabled and (s.last_success is null or s.generation <> c.generation)) as retain
    from plan_backup.control c cross join plan_backup.status s where c.singleton and s.singleton`.execute(q)).rows[0]?.retain ?? false;
}

/** Lock held through deletion, so a backup/restore cut cannot race the final reference check. */
export async function withStorageCleanup<T>(db: Db, cleanup: (trx: Transaction<Database>) => Promise<T>): Promise<T | undefined> {
  return db.kysely.transaction().execute(async (trx) => {
    const lock = await sql<{ locked: boolean }>`select pg_try_advisory_xact_lock_shared(${BACKUP_CONTROL_LOCK}) as locked`.execute(trx);
    if (!lock.rows[0]?.locked || await backupMaintenance(trx)) return undefined;
    return cleanup(trx);
  });
}

/** Final physical deletion check. Object keys are immutable and newly uploaded keys are never reused. */
export async function unprotectedObjects(q: Q, keys: readonly string[]): Promise<string[]> {
  if (!keys.length || await retainBackupObjects(q)) return [];
  const backedUp = await backupGuardExists(q);
  const protection = backedUp ? sql`union all select key from plan_backup.objects
    union all select key from plan_backup.return_objects
    union all select key from plan_backup.object_events` : sql``;
  const r = await sql<{ key: string }>`select distinct k.key from unnest(${keys}::text[]) k(key)
    where not exists (select 1 from (select key from (${sql.raw(objectReferences)}) live ${protection}) refs where refs.key = k.key)`.execute(q);
  return r.rows.map(({ key }) => key);
}
