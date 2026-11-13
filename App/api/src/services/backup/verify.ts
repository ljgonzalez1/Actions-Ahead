import { DATABASE } from '@plan/config';
import type { Client } from 'pg';
import { buildMigrations } from '../../db/migrations.ts';
import { backupSchemaTables, ident, tableName } from './journal.ts';
import { ReplayError } from './replay.ts';

const columns = `select table_name, column_name, data_type, udt_name, is_nullable,
    character_maximum_length, column_default, is_identity, identity_generation
  from information_schema.columns where table_schema = 'public' and table_name = any($1)
  order by table_name, ordinal_position`;
const constraints = `select t.relname, c.conname, c.convalidated, pg_get_constraintdef(c.oid) as definition
  from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace
  where n.nspname = 'public' and t.relname = any($1) order by t.relname, c.conname`;
const indexes = `select tablename, indexname, indexdef from pg_indexes
  where schemaname = 'public' and tablename = any($1) order by tablename, indexname`;

export async function verifySchema(source: Client, target: Client): Promise<void> {
  const tables = [...backupSchemaTables.keys()];
  const read = async (client: Client) => ({
    tables: (await client.query(`select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') order by relname`)).rows.map((row) => row['relname']),
    columns: (await client.query(columns, [tables])).rows,
    constraints: (await client.query(constraints, [tables])).rows,
    indexes: (await client.query(indexes, [tables])).rows,
    migrations: (await client.query(`select name from ${tableName(DATABASE.migrationTable)} order by name`)).rows.map((row) => row['name']),
  });
  const [primary, backup] = await Promise.all([read(source), read(target)]);
  const expectedMigrations = Object.keys(buildMigrations('postgres')).sort();
  if (primary.tables.length !== backupSchemaTables.size || primary.tables.some((table) => !backupSchemaTables.has(table)) ||
      primary.constraints.some((constraint) => !constraint['convalidated']) ||
      JSON.stringify(primary.migrations) !== JSON.stringify(expectedMigrations) ||
      JSON.stringify(primary) !== JSON.stringify(backup)) throw new ReplayError('schema', 'compare', 'incompatible');
}

export interface SequencePosition { sequence: string; next: string }

export async function sequencePositions(client: Client, repair = false): Promise<SequencePosition[]> {
  const result = await client.query<{ sequence: string; table: string; column: string; increment: string; max: string }>(`
    select s.relname as sequence, t.relname as table, a.attname as column, q.seqincrement::text as increment, q.seqmax::text as max
    from pg_sequence q join pg_class s on s.oid = q.seqrelid join pg_namespace n on n.oid = s.relnamespace
    join pg_depend d on d.classid = 'pg_class'::regclass and d.objid = s.oid and d.refclassid = 'pg_class'::regclass and d.deptype in ('a', 'i')
    join pg_class t on t.oid = d.refobjid and t.relnamespace = s.relnamespace
    join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
    where n.nspname = 'public' order by s.relname`);
  const positions: SequencePosition[] = [];
  for (const sequence of result.rows) {
    if (!backupSchemaTables.has(sequence.table) || sequence.increment !== '1') throw new ReplayError('sequence', 'compare', 'incompatible');
    const name = tableName(sequence.sequence);
    const current = (await client.query<{ last: string; called: boolean }>(`select last_value::text as last, is_called as called from ${name}`)).rows[0]!;
    const used = (await client.query<{ last: string }>(`select coalesce(max(${ident(sequence.column)}), 0)::text as last from ${tableName(sequence.table)}`)).rows[0]!;
    const next = BigInt(current.last) + (current.called ? 1n : 0n);
    const minimum = BigInt(used.last) + 1n;
    const safe = next < minimum ? minimum : next;
    if (safe > BigInt(sequence.max) || !repair && next !== safe) throw new ReplayError('sequence', 'compare', 'out-of-range');
    if (next !== safe) await client.query(`alter sequence ${name} restart with ${safe}`);
    positions.push({ sequence: sequence.sequence, next: safe.toString() });
  }
  return positions;
}
