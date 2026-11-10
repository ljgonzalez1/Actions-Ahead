import type { Client } from 'pg';
import { backupTables, ident, tableName } from './journal.ts';

export interface JournalEvent {
  relation: string;
  action: 'INSERT' | 'UPDATE' | 'DELETE' | 'TRUNCATE';
  old_key: string | null;
  new_row: string | null;
}

export class ReplayError extends Error {
  constructor(readonly relation: string, readonly action: string, readonly sqlState: string, readonly batch?: string) {
    super('A journal event could not be applied');
  }
}

function errorCode(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : 'unknown';
}

export async function applyJournalEvent(target: Client, event: JournalEvent): Promise<void> {
  const key = backupTables.get(event.relation);
  if (!key) throw new ReplayError('unknown', 'unknown', 'relation');
  const table = tableName(event.relation);
  // Convert composite values using PostgreSQL, retaining bigint precision and nullable fields.
  const keyMatches = (arg: number) => key.map((column) => `t.${ident(column)} = (jsonb_populate_record(null::${table}, $${arg}::jsonb)).${ident(column)}`).join(' and ');
  try {
    if (event.action === 'TRUNCATE') {
      await target.query(`truncate table ${table}`);
      return;
    }
    if (event.action === 'INSERT') {
      await target.query(`insert into ${table} select * from jsonb_populate_record(null::${table}, $1::jsonb)`, [event.new_row]);
      return;
    }
    if (event.action === 'DELETE') {
      const changed = await target.query(`delete from ${table} t where ${keyMatches(1)}`, [event.old_key]);
      if (changed.rowCount !== 1) throw new ReplayError(event.relation, event.action, 'missing');
      return;
    }
    const columns = await target.query<{ attname: string }>(
      'select attname from pg_attribute where attrelid = $1::regclass and attnum > 0 and not attisdropped order by attnum', [table],
    );
    const fields = columns.rows.map((column) => ident(column.attname)).join(', ');
    const changed = await target.query(
      `update ${table} t set (${fields}) = (select ${fields} from jsonb_populate_record(null::${table}, $1::jsonb)) where ${keyMatches(2)}`,
      [event.new_row, event.old_key],
    );
    if (changed.rowCount !== 1) throw new ReplayError(event.relation, event.action, 'missing');
  } catch (error) {
    if (error instanceof ReplayError) throw error;
    throw new ReplayError(event.relation, event.action, errorCode(error));
  }
}
