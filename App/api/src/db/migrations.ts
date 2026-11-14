import type { Migration } from 'kysely/migration';
import type { Dialect } from './connection.ts';
import { addColumn, createTable, existingTables, type AnyDb } from './ddl.ts';
import { TABLES } from './schema.ts';

/** This installation starts with a fresh v8 PostgreSQL schema. */
export function buildMigrations(dialect: Dialect): Record<string, Migration> {
  const accounts = TABLES.filter((table) => table.name === 'avatar_objects' || table.name === 'mail_outbox');
  const users = TABLES.find((table) => table.name === 'users')!;
  const push = TABLES.find((table) => table.name === 'push_subscriptions')!;
  const pushDeviceIndex = push.indexes!.find((index) => index.name === 'push_device_uq')!;
  const nodeState = TABLES.find((table) => table.name === 'node_state')!;
  const initial = TABLES.filter((table) => !accounts.includes(table) && !V8_UPLOAD_TABLES.includes(table) && table !== V8_PUSH_JOBS && table !== V8_NODE_ATTEMPTS).map((table) => {
    if (table === push) {
      return { ...table, columns: table.columns.filter(({ name }) => name !== 'device_id' && name !== 'expires_at'), indexes: push.indexes!.filter((index) => index !== pushDeviceIndex) };
    }
    const laterColumns = table === users ? ['avatar_key'] : table === nodeState ? ['decision', 'exceptions', 'timer_paused'] : [];
    return laterColumns.length ? { ...table, columns: table.columns.filter((column) => !laterColumns.includes(column.name)) } : table;
  });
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
    '0005_admin_smtp': {
      async up(db: AnyDb): Promise<void> {
        const table = TABLES.find((t) => t.name === 'admin_mail_deliveries');
        if (!table) throw new Error('admin_mail_deliveries schema is missing');
        await createTable(db, table, dialect);
      },
      async down(db: AnyDb): Promise<void> {
        await db.schema.dropTable('admin_mail_deliveries').ifExists().execute();
      },
    },
    '0004_account_avatars': {
      async up(db: AnyDb): Promise<void> {
        const columns = (await existingTables(db)).get('users') ?? new Set<string>();
        const table = TABLES.find((t) => t.name === 'users');
        if (!table) throw new Error('users schema is missing');
        if (!columns.has('avatar_key')) await addColumn(db, table, 'avatar_key', dialect);
        if (!columns.has('avatar_revision')) await addColumn(db, table, 'avatar_revision', dialect);
      },
      async down(db: AnyDb): Promise<void> {
        await db.schema.alterTable('users').dropColumn('avatar_revision').execute();
        await db.schema.alterTable('users').dropColumn('avatar_key').execute();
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
