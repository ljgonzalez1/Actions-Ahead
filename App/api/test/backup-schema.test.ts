import { DATABASE } from '@plan/config';
import type { Client } from 'pg';
import { describe, expect, it } from 'vitest';
import { buildMigrations } from '../src/db/migrations.ts';
import { backupSchemaTables, backupTables, tableName } from '../src/services/backup/journal.ts';
import { beforeRestore } from '../src/services/backup/restoreSql.ts';
import { verifySchema } from '../src/services/backup/verify.ts';

const names = [...backupSchemaTables.keys()].sort();
const preview = 'upload_preview_pages';
const migrations = Object.keys(buildMigrations('postgres')).sort();

function database(options: { tables?: string[]; columns?: string[]; validated?: boolean; migrationNames?: string[] } = {}) {
  const query = async (text: string, params?: unknown[]) => {
    if (text.includes('from pg_class c join')) return { rows: (options.tables ?? names).map((relname) => ({ relname })) };
    if (text.includes('information_schema.columns')) {
      expect(params).toEqual([expect.arrayContaining([preview])]);
      return { rows: (options.columns ?? ['page_offset']).map((column_name) => ({ table_name: preview, column_name })) };
    }
    if (text.includes('pg_constraint')) {
      expect(params).toEqual([expect.arrayContaining([preview])]);
      return { rows: [{ relname: preview, convalidated: options.validated ?? true }] };
    }
    if (text.includes('pg_indexes')) {
      expect(params).toEqual([expect.arrayContaining([preview])]);
      return { rows: [{ tablename: preview, indexname: 'upload_previews_expiry_idx' }] };
    }
    if (text.includes(tableName(DATABASE.migrationTable))) return { rows: (options.migrationNames ?? migrations).map((name) => ({ name })) };
    throw new Error(`Unexpected query: ${text}`);
  };
  return { query } as unknown as Client;
}

describe('backup schema includes transient tables', () => {
  it('verifies a migrated primary and replica without including preview rows in the journal', async () => {
    expect(backupTables.has(preview)).toBe(false);
    await expect(verifySchema(database(), database())).resolves.toBeUndefined();
  });

  it.each([
    { tables: names.filter((name) => name !== preview) },
    { tables: [...names, 'unexpected_table'] },
    { columns: ['page_offset', 'extra'] },
    { validated: false },
    { migrationNames: migrations.slice(1) },
  ])('fails closed on an incompatible schema (%j)', async (options) => {
    await expect(verifySchema(database(), database(options))).rejects.toThrow();
  });

  it('refuses identical copies with an unknown migration or an unvalidated constraint', async () => {
    const invalid = database({ validated: false });
    await expect(verifySchema(invalid, invalid)).rejects.toThrow();
    const unknown = database({ migrationNames: [...migrations, '9999_foreign'] });
    await expect(verifySchema(unknown, unknown)).rejects.toThrow();
  });

  it('includes the transient table when clearing the primary during a guarded restore', () => {
    const sql = beforeRestore({ confirmation: '12345678-1234-1234-1234-123456789012', checkpoint: '123', source: { system: '42', database: 'plan' }, positions: [] });
    expect(sql.indexOf('insert into plan_backup.return_objects')).toBeLessThan(sql.indexOf('truncate table'));
    expect(sql.slice(sql.indexOf('truncate table'))).toContain(tableName(preview));
    expect(sql).toContain('pg_control_system()');
    expect(sql).toContain('c.enabled and c.maintenance');
  });
});
