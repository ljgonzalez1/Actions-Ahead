import { DATABASE } from '@plan/config';
import { Migrator, type MigrationResult } from 'kysely/migration';
import type { Db } from './connection.ts';
import { addColumn, createTable, ensureForeignKey, ensureIndex, existingTables } from './ddl.ts';
import { buildMigrations } from './migrations.ts';
import { TABLES } from './schema.ts';

/** The database has tables with our names that belong to another program or version */
export class SchemaConflictError extends Error {
  override name = 'SchemaConflictError';
}

function migrator(db: Db): Migrator {
  const migrations = buildMigrations();
  return new Migrator({
    db: db.kysely,
    provider: { getMigrations: async () => migrations },
    migrationTableName: DATABASE.migrationTable,
    migrationLockTableName: DATABASE.migrationLockTable,
  });
}

function check(results: MigrationResult[] | undefined, error: unknown): string[] {
  if (error) {
    const failed = results?.find((r) => r.status === 'Error');
    throw new Error(`Migration failed${failed ? ` «${failed.migrationName}»` : ''}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return (results ?? []).filter((r) => r.status === 'Success').map((r) => `${r.direction === 'Up' ? '↑' : '↓'} ${r.migrationName}`);
}

/**
 * Before migrating: tables with our names but without the columns that identify each row belong
 * to another version or program, and are never modified.
 */
async function guardForeignTables(db: Db): Promise<void> {
  const existing = await existingTables(db.kysely);
  if (existing.has(DATABASE.migrationTable)) return;
  const foreign: string[] = [];
  for (const t of TABLES) {
    const cols = existing.get(t.name);
    if (cols && !t.primaryKey.every((k) => cols.has(k))) foreign.push(t.name);
  }
  if (foreign.length)
    throw new SchemaConflictError(
      `The database already has tables of another version or program (${foreign.join(', ')}). ` +
        'This is a new instance and does not modify them: use an empty database (change DB_NAME) or delete them if you no longer need them.',
    );
}

export async function migrateToLatest(db: Db): Promise<string[]> {
  await guardForeignTables(db);
  const { results, error } = await migrator(db).migrateToLatest();
  return check(results, error);
}

/** Migrations not applied yet (the API instances wait for the «migrate» service) */
export async function pendingMigrations(db: Db): Promise<string[]> {
  try {
    const list = await migrator(db).getMigrations();
    return list.filter((m) => !m.executedAt).map((m) => m.name);
  } catch {
    return ['?'];
  }
}

export async function migrateDown(db: Db): Promise<string[]> {
  const { results, error } = await migrator(db).migrateDown();
  return check(results, error);
}

/**
 * Schema repair: creates missing tables, columns and indexes (for instance after someone dropped
 * a column by hand). Never deletes anything. Returns what it repaired.
 */
export async function repairSchema(db: Db): Promise<string[]> {
  const done: string[] = [];
  const existing = await existingTables(db.kysely);
  for (const t of TABLES) {
    const cols = existing.get(t.name);
    if (!cols) {
      await createTable(db.kysely, t);
      done.push(`table ${t.name} created`);
      continue;
    }
    for (const col of t.columns)
      if (!cols.has(col.name)) {
        await addColumn(db.kysely, t, col.name);
        done.push(`column ${t.name}.${col.name} added`);
      }
    for (const idx of t.indexes ?? []) if (await ensureIndex(db.kysely, t.name, idx)) done.push(`index ${idx.name} created`);
  }
  // Foreign keys by uid (REQ_UID_DB): a restore switches in tables without them
  for (const t of TABLES) for (const fk of t.foreignKeys ?? []) if (await ensureForeignKey(db.kysely, t.name, fk)) done.push(`foreign key ${fk.name} created`);
  return done;
}
