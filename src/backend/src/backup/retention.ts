import { BACKUP } from '@plan/config';
import { sql } from 'kysely';
import type { Db } from '../db/connection.ts';
import { readState, activeTask } from './state.ts';
import { columnsIn, schemaExists, type Q } from './tables.ts';

/**
 * Retention of S3 objects by the backup (REQ_S3_REFERENCES, REQ_S3_TRIM). The purge of
 * unreferenced objects (services area) must keep every object an enabled, restorable backup still
 * points to, and the ones of the return point of the last restore. It calls
 * `listObjectKeysNeededByBackup()` right before deleting and keeps every key it returns.
 *
 * Fail-closed: if the backup database cannot be read, or a restore or a clone is running, it throws
 * BackupRetentionError and the purge must not delete anything (retry later).
 *
 * Integration point: S3_KEY_COLUMNS lists the columns that hold object keys (relative to S3_PREFIX).
 * A table of another area that stores keys (avatars…) adds its columns here, so the purge, the
 * restore check and this list stay the same.
 */

export interface S3KeyColumn {
  table: string;
  column: string;
}

export const S3_KEY_COLUMNS: S3KeyColumn[] = [
  { table: 'attachments', column: 'object_key' },
  { table: 'attachments', column: 'thumb_key' },
  // The active avatar of each account (services area, REQ_AVATAR_REPLACE). Not storage_objects.object_key:
  // the catalog also lists unreferenced, pending and deleting objects, and retaining them would stop every purge
  { table: 'user_avatars', column: 'object_key' },
];

export class BackupRetentionError extends Error {
  override name = 'BackupRetentionError';
  constructor(
    public readonly reason: 'busy' | 'unreachable',
    message: string,
  ) {
    super(message);
  }
}

/** Every non-empty key of the key columns found in a schema (tables or columns it lacks are skipped) */
export async function keysInSchema(q: Q, schema: string, columns: readonly S3KeyColumn[] = S3_KEY_COLUMNS): Promise<Set<string>> {
  const out = new Set<string>();
  if (!(await schemaExists(q, schema))) return out;
  const existing = await columnsIn(q, schema);
  for (const { table, column } of columns) {
    if (!existing.get(table)?.has(column)) continue;
    const r = await sql<{ k: string }>`select distinct ${sql.id(column)} as k from ${sql.id(schema, table)} where ${sql.id(column)} is not null and ${sql.id(column)} <> ''`.execute(q);
    for (const row of r.rows) out.add(row.k);
  }
  return out;
}

export class BackupRetention {
  constructor(
    private readonly main: Db,
    /** The backup database (null: not configured) */
    private readonly backup: () => Db | null,
  ) {}

  /**
   * Keys of S3 objects the backup still needs: the live copy (and a staging copy being built) while
   * the backup is enabled, and the return point of the last restore in the main database.
   *
   * Fails closed while a clone (turning the backup on, a rebuild) or a restore is pending or running,
   * from the moment it is asked for: a clone reads a snapshot of the main database and fills the
   * staging copy table by table, so a file deleted in the main database after that snapshot may be
   * referenced by rows not copied yet. The situation is read before and after the keys: a task that
   * started (or a new generation) in between makes the answer unsafe, and it fails closed too.
   *
   * Why a deletion already past this check cannot cross a later snapshot: the deletion of the
   * catalog (StorageCatalog.runDeletion) first checks, under the lock of the object, that nothing in
   * the main database references it, and no new reference can appear after that. A clone whose
   * snapshot starts later sees no row naming the key; one that started earlier is running, and this
   * check refuses.
   */
  async listObjectKeysNeededByBackup(columns: readonly S3KeyColumn[] = S3_KEY_COLUMNS): Promise<Set<string>> {
    const before = await this.situation();
    const keys = await keysInSchema(this.main.kysely, BACKUP.schemas.returnPoint, columns);
    const backup = this.backup();
    if (backup && before.mode !== 'disabled') {
      try {
        for (const schema of [BACKUP.schemas.live, BACKUP.schemas.staging]) for (const k of await keysInSchema(backup.kysely, schema, columns)) keys.add(k);
      } catch (e) {
        throw new BackupRetentionError('unreachable', `The backup database cannot be read (${e instanceof Error ? e.name : 'error'}): nothing may be purged until it answers`);
      }
    }
    const after = await this.situation();
    if (after.mode !== before.mode || after.generation !== before.generation) throw new BackupRetentionError('busy', 'The backup changed while its files were listed: try the purge again');
    return keys;
  }

  /** The mode and generation of the backup; throws «busy» while a clone or a restore is pending or running */
  private async situation(): Promise<{ mode: string; generation: number }> {
    const state = await readState(this.main.kysely);
    const task = await activeTask(this.main.kysely);
    if (task?.kind === 'restore') throw new BackupRetentionError('busy', 'A restore is running: try the purge again when it ends');
    if (task || state.mode === 'rebuilding') throw new BackupRetentionError('busy', 'The backup is being cloned: try the purge again when the clone ends');
    return { mode: state.mode, generation: state.generation };
  }
}
