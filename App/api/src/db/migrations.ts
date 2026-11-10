import type { Migration } from 'kysely/migration';
import type { Dialect } from './connection.ts';
import { addColumn, createTable, existingTables, type AnyDb } from './ddl.ts';
import { TABLES } from './schema.ts';

/** This installation starts with a fresh v8 PostgreSQL schema. */
export function buildMigrations(dialect: Dialect): Record<string, Migration> {
  return {
    '0001_v8': {
      async up(db: AnyDb): Promise<void> {
        for (const table of TABLES) await createTable(db, table, dialect);
      },
      async down(db: AnyDb): Promise<void> {
        for (const table of [...TABLES].reverse()) await db.schema.dropTable(table.name).ifExists().execute();
      },
    },
    '0002_decision_paths': {
      async up(db: AnyDb): Promise<void> {
        const cols = (await existingTables(db)).get('node_state') ?? new Set<string>();
        const table = TABLES.find((t) => t.name === 'node_state');
        if (!table) throw new Error('node_state schema is missing');
        for (const name of ['choices', 'discarded']) if (!cols.has(name)) await addColumn(db, table, name, dialect);
      },
      async down(db: AnyDb): Promise<void> {
        await db.schema.alterTable('node_state').dropColumn('discarded').execute();
        await db.schema.alterTable('node_state').dropColumn('choices').execute();
      },
    },
    '0003_quantitative_progress': {
      async up(db: AnyDb): Promise<void> {
        const cols = (await existingTables(db)).get('node_state') ?? new Set<string>();
        const table = TABLES.find((t) => t.name === 'node_state');
        if (!table) throw new Error('node_state schema is missing');
        if (!cols.has('metrics')) await addColumn(db, table, 'metrics', dialect);
      },
      async down(db: AnyDb): Promise<void> {
        await db.schema.alterTable('node_state').dropColumn('metrics').execute();
      },
    },
  };
}
