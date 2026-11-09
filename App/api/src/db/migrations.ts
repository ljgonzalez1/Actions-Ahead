import type { Migration } from 'kysely/migration';
import type { Dialect } from './connection.ts';
import { addColumn, createTable, existingTables, type AnyDb } from './ddl.ts';
import { TABLES, V7_TABLES, type TableDef } from './schema.ts';

/**
 * Migrations (up and down). Version 6 is a new instance (files in an object store, not in the
 * database): it starts with its own first migration. Version 7 adds 0002_v7 (a v6 database is
 * brought up to date, keeping all its data).
 * Each one is immutable once published: a future schema change is added as a new migration
 * (0002_…) and reflected in schema.ts too (used by the start-up repair).
 *
 *   node server.mjs migrate       → to the latest version (the «migrate» service of compose does it)
 *   node server.mjs db:rollback   → one version down
 */

/** Columns added by version 7 to tables of version 6 */
const V7_COLUMNS: ReadonlyArray<{ table: string; column: string }> = [{ table: 'node_state', column: 'checklist' }];

/** Schema of version 1 of this instance (the schema of v6: without what v7 added) */
const SCHEMA_V1: readonly TableDef[] = (structuredClone(TABLES) as TableDef[])
  .filter((t) => !V7_TABLES.some((n) => n.name === t.name))
  .map((t) => ({ ...t, columns: t.columns.filter((c) => !V7_COLUMNS.some((x) => x.table === t.name && x.column === c.name)) }));

export function buildMigrations(dialect: Dialect): Record<string, Migration> {
  return {
    '0001_v6': {
      async up(db: AnyDb): Promise<void> {
        for (const t of SCHEMA_V1) await createTable(db, t, dialect);
      },
      async down(db: AnyDb): Promise<void> {
        for (const t of [...SCHEMA_V1].reverse()) await db.schema.dropTable(t.name).ifExists().execute();
      },
    },
    // v7: operations, notes and shared links; the checklist of a step (its progress)
    '0002_v7': {
      async up(db: AnyDb): Promise<void> {
        for (const t of V7_TABLES) await createTable(db, t, dialect);
        const existing = await existingTables(db);
        for (const { table, column } of V7_COLUMNS) {
          const def = TABLES.find((t) => t.name === table);
          if (def && !existing.get(table)?.has(column)) await addColumn(db, def, column, dialect);
        }
      },
      async down(db: AnyDb): Promise<void> {
        for (const t of [...V7_TABLES].reverse()) await db.schema.dropTable(t.name).ifExists().execute();
        for (const { table, column } of V7_COLUMNS) await db.schema.alterTable(table).dropColumn(column).execute();
      },
    },
  };
}
