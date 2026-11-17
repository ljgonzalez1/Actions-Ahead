import { APP_VERSION } from '@plan/config';
import { sql } from 'kysely';
import type { Db } from './connection.ts';
import { BACKUP_TABLE_NAMES, TABLES as ALL_TABLES } from './schema.ts';

/** The tables of the backup subsystem describe the copy of this instance, not its data: they are not moved (REQ_BACKUP_SYNC) */
const TABLES = ALL_TABLES.filter((t) => !BACKUP_TABLE_NAMES.has(t.name));

/**
 * Export and import of every table in an engine-independent format (JSON), to move the instance
 * to another database (e.g. from a local PostgreSQL to AWS RDS with MySQL): export from the old
 * one, import into the new one (already migrated).
 *
 * The bytes of the files are NOT in the dump: they live in the file storage (S3: the ./s3 folder
 * with the bundled service). The dump has the rows that point to them, so the storage must be
 * copied too (or the new instance must use the same bucket).
 */

export const DUMP_FORMAT = 'action-plan-db';
/** The version of the dumps: the version of the application (a dump of another version is refused) */
export const DUMP_VERSION = APP_VERSION;
const FILES_NOTE = 'The bytes of the attached files are not in this dump: they are in the file storage (S3; the ./s3 folder with the bundled «s3» service). Copy it too, or keep using the same bucket.';
/** Rows per insert statement */
const BATCH = 200;

export interface DumpFile {
  format: typeof DUMP_FORMAT;
  version: typeof DUMP_VERSION;
  exportedAt: string;
  engine: string;
  /** Where the bytes of the files are (never in the dump) */
  files?: string;
  tables: Record<string, Array<Record<string, unknown>>>;
}

const BLOB_COLS = new Set(TABLES.flatMap((t) => t.columns.filter((c) => c.type === 'blob').map((c) => `${t.name}.${c.name}`)));
const BOOL_COLS = new Set(TABLES.flatMap((t) => t.columns.filter((c) => c.type === 'bool').map((c) => `${t.name}.${c.name}`)));
const SERIAL_TABLES = TABLES.filter((t) => t.columns.some((c) => c.type === 'serial')).map((t) => ({ table: t.name, column: t.columns.find((c) => c.type === 'serial')?.name ?? 'id' }));

export async function exportAll(db: Db): Promise<DumpFile> {
  const tables: DumpFile['tables'] = {};
  for (const t of TABLES) {
    const r = await sql<Record<string, unknown>>`select * from ${sql.id(t.name)}`.execute(db.kysely);
    tables[t.name] = r.rows.map((row) => {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        if (BLOB_COLS.has(`${t.name}.${k}`) && v) out[k] = { base64: Buffer.from(v as Uint8Array).toString('base64') };
        else if (BOOL_COLS.has(`${t.name}.${k}`)) out[k] = v === null ? null : Boolean(v);
        else out[k] = v;
      }
      return out;
    });
  }
  return { format: DUMP_FORMAT, version: DUMP_VERSION, exportedAt: new Date().toISOString(), engine: db.engine, files: FILES_NOTE, tables };
}

/** Imports a dump into a migrated database (the content of every table is replaced) */
export async function importAll(db: Db, dump: DumpFile): Promise<Record<string, number>> {
  if (dump.format !== DUMP_FORMAT) throw new Error('The file is not an Action Plan database dump (unknown format)');
  if (dump.version !== DUMP_VERSION) throw new Error(`The dump is of version ${String(dump.version)}: only dumps of version ${DUMP_VERSION} (Action Plan ${APP_VERSION}) can be imported`);
  const counts: Record<string, number> = {};
  await db.kysely.transaction().execute(async (trx) => {
    for (const t of TABLES) {
      const rows = dump.tables[t.name] ?? [];
      await sql`delete from ${sql.id(t.name)}`.execute(trx);
      const cols = t.columns.map((c) => c.name);
      for (let i = 0; i < rows.length; i += BATCH) {
        const batch = rows.slice(i, i + BATCH);
        const values = batch.map(
          (row) =>
            sql`(${sql.join(
              cols.map((c) => {
                const v = row[c];
                if (v && typeof v === 'object' && 'base64' in (v as Record<string, unknown>)) return Buffer.from(String((v as { base64: string }).base64), 'base64');
                return v === undefined ? null : v;
              }),
            )})`,
        );
        if (values.length) await sql`insert into ${sql.id(t.name)} (${sql.join(cols.map((c) => sql.id(c)))}) values ${sql.join(values)}`.execute(trx);
      }
      counts[t.name] = rows.length;
    }
    for (const s of SERIAL_TABLES)
        await sql`select setval(pg_get_serial_sequence(${s.table}, ${s.column}), coalesce((select max(${sql.id(s.column)}) from ${sql.id(s.table)}), 0) + 1, false)`.execute(trx);
  });
  return counts;
}
