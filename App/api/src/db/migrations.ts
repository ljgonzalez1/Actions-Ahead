import type { Migration } from 'kysely/migration';
import type { Dialect } from './connection.ts';
import { createTable, type AnyDb } from './ddl.ts';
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
  };
}
