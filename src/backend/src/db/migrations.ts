import type { Migration } from 'kysely/migration';
import { createTable, ensureForeignKey, type AnyDb } from './ddl.ts';
import { TABLES } from './schema.ts';

/**
 * Migrations (up and down). Version 0.8.1 is a new, empty instance (AP2_INSTANCIA_NUEVA): it starts with
 * a single clean initial migration and keeps nothing of earlier versions. Each migration is
 * immutable once published: a future schema change is added as a new migration (0002_…) and
 * reflected in schema.ts too (used by the start-up repair).
 *
 *   node server.mjs migrate       → to the latest version (the «migrate» service of compose does it)
 *   node server.mjs db:rollback   → one version down
 */
export function buildMigrations(): Record<string, Migration> {
  return {
    '0001_initial': {
      async up(db: AnyDb): Promise<void> {
        for (const t of TABLES) await createTable(db, t);
        // Foreign keys by uid (AP2_UID_DB) once every table exists
        for (const t of TABLES) for (const fk of t.foreignKeys ?? []) await ensureForeignKey(db, t.name, fk);
      },
      async down(db: AnyDb): Promise<void> {
        for (const t of [...TABLES].reverse()) await db.schema.dropTable(t.name).ifExists().execute();
      },
    },
  };
}
