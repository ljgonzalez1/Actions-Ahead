import type { Migration } from 'kysely/migration';
import type { Dialect } from './connection.ts';
import { addColumn, createTable, ensureIndex, type AnyDb } from './ddl.ts';
import { TABLES, V8_NODE_ATTEMPTS, V8_PUSH_JOBS, V8_UPLOAD_TABLES } from './schema.ts';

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
        for (const table of initial) await createTable(db, table, dialect);
      },
      async down(db: AnyDb): Promise<void> {
        for (const table of [...initial].reverse()) await db.schema.dropTable(table.name).ifExists().execute();
      },
    },
    '0002_account_media_and_mail': {
      async up(db: AnyDb): Promise<void> {
        for (const table of accounts) await createTable(db, table, dialect);
        await addColumn(db, users, 'avatar_key', dialect);
        await db.schema.alterTable('users').addForeignKeyConstraint('users_avatar_fk', ['avatar_key'], 'avatar_objects', ['object_key']).execute();
      },
      async down(db: AnyDb): Promise<void> {
        await db.schema.alterTable('users').dropColumn('avatar_key').execute();
        for (const table of [...accounts].reverse()) await db.schema.dropTable(table.name).ifExists().execute();
      },
    },
    '0003_uploads_and_drafts': {
      async up(db: AnyDb): Promise<void> {
        for (const table of V8_UPLOAD_TABLES) await createTable(db, table, dialect);
        for (const table of V8_UPLOAD_TABLES) {
          await db.schema.alterTable(table.name).addForeignKeyConstraint(`${table.name}_user_fk`, ['user_id'], 'users', ['id']).onDelete('cascade').execute();
        }
      },
      async down(db: AnyDb): Promise<void> {
        for (const table of [...V8_UPLOAD_TABLES].reverse()) await db.schema.dropTable(table.name).ifExists().execute();
      },
    },
    '0004_decision_progress': {
      async up(db: AnyDb): Promise<void> {
        await addColumn(db, nodeState, 'decision', dialect);
      },
      async down(db: AnyDb): Promise<void> {
        await db.schema.alterTable('node_state').dropColumn('decision').execute();
      },
    },
    '0005_device_push_jobs': {
      async up(db: AnyDb): Promise<void> {
        await addColumn(db, push, 'device_id', dialect);
        await addColumn(db, push, 'expires_at', dialect);
        await ensureIndex(db, dialect, push.name, pushDeviceIndex);
        await db.schema.alterTable('push_subscriptions').addForeignKeyConstraint('push_subscription_device_fk', ['user_id', 'device_id'], 'offline_devices', ['user_id', 'device_id']).onDelete('cascade').execute();
        await createTable(db, V8_PUSH_JOBS, dialect);
        await db.schema.alterTable('push_jobs').addForeignKeyConstraint('push_job_device_fk', ['user_id', 'device_id'], 'offline_devices', ['user_id', 'device_id']).onDelete('cascade').execute();
      },
      async down(db: AnyDb): Promise<void> {
        await db.schema.dropTable('push_jobs').execute();
        await db.schema.alterTable('push_subscriptions').dropConstraint('push_subscription_device_fk').execute();
        await db.schema.dropIndex(pushDeviceIndex.name).execute();
        await db.schema.alterTable('push_subscriptions').dropColumn('expires_at').execute();
        await db.schema.alterTable('push_subscriptions').dropColumn('device_id').execute();
      },
    },
    '0006_progress_exceptions': {
      async up(db: AnyDb): Promise<void> {
        await addColumn(db, nodeState, 'exceptions', dialect);
        await addColumn(db, nodeState, 'timer_paused', dialect);
      },
      async down(db: AnyDb): Promise<void> {
        await db.schema.alterTable('node_state').dropColumn('timer_paused').execute();
        await db.schema.alterTable('node_state').dropColumn('exceptions').execute();
      },
    },
    '0007_node_attempts': {
      async up(db: AnyDb): Promise<void> {
        await createTable(db, V8_NODE_ATTEMPTS, dialect);
        await db.schema.alterTable('node_attempts').addForeignKeyConstraint('node_attempts_user_fk', ['user_id'], 'users', ['id']).onDelete('cascade').execute();
      },
      async down(db: AnyDb): Promise<void> {
        await db.schema.dropTable('node_attempts').execute();
      },
    },
  };
}
