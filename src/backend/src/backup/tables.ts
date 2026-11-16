import { createHash } from 'node:crypto';
import { sql, type Kysely, type Transaction } from 'kysely';
import { columnType } from '../db/ddl.ts';
import { BACKUP_TABLE_NAMES, TABLES, type ColumnDef, type Database, type TableDef } from '../db/schema.ts';

/**
 * The tables the backup copies (REQ_BACKUP_SYNC): every table of the app except the ones of the
 * backup subsystem itself. A table another area adds to TABLES is copied automatically.
 *
 * The helpers here work on schema-qualified names, so the same definitions build the live copy and
 * the staging area of the backup database and the candidate of a restore in the main database.
 */

export type Q = Kysely<Database> | Transaction<Database>;

export const REPLICATED_TABLES: readonly TableDef[] = TABLES.filter((t) => !BACKUP_TABLE_NAMES.has(t.name));

const BY_NAME = new Map(REPLICATED_TABLES.map((t) => [t.name, t]));

export function replicatedTable(name: string): TableDef | null {
  return BY_NAME.get(name) ?? null;
}

/** Hash of the definitions: a new version with other tables or columns gets another one */
export function schemaFingerprint(defs: readonly TableDef[] = REPLICATED_TABLES): string {
  const shape = defs.map((t) => ({ name: t.name, columns: t.columns.map((c) => [c.name, c.type, c.nullable ?? false, c.default ?? null]), primaryKey: t.primaryKey, indexes: (t.indexes ?? []).map((i) => [i.name, i.columns, i.unique ?? false]) }));
  return createHash('sha256').update(JSON.stringify(shape)).digest('hex').slice(0, 32);
}

/** The schema the app tables live in (normally «public») */
export async function currentSchema(q: Q): Promise<string> {
  const r = await sql<{ s: string }>`select current_schema() as s`.execute(q);
  const s = r.rows[0]?.s;
  if (!s) throw new Error('The database has no current schema');
  return s;
}

function columnSql(c: ColumnDef) {
  const type = columnType(c.type);
  const parts = [sql.id(c.name), typeof type === 'string' ? sql.raw(type) : type];
  if (!c.nullable && c.type !== 'serial') parts.push(sql`not null`);
  if (c.default !== undefined) parts.push(sql`default ${sql.lit(c.default)}`);
  return sql.join(parts, sql` `);
}

/** Name of the primary key, the same the migration gives it (Kysely names a one-column key «<table>_pkey») */
export const primaryKeyName = (def: TableDef): string => (def.primaryKey.length === 1 ? `${def.name}_pkey` : `${def.name}_pk`);

/** Creates a table (with its key and indexes, like the migration does) in a given schema */
export async function createTableIn(q: Q, schema: string, def: TableDef): Promise<void> {
  const parts = def.columns.map(columnSql);
  parts.push(sql`constraint ${sql.id(primaryKeyName(def))} primary key (${sql.join(def.primaryKey.map((k) => sql.id(k)))})`);
  await sql`create table ${sql.id(schema, def.name)} (${sql.join(parts)})`.execute(q);
  for (const idx of def.indexes ?? []) await sql`create ${idx.unique ? sql`unique index` : sql`index`} ${sql.id(idx.name)} on ${sql.id(schema, def.name)} (${sql.join(idx.columns.map((c) => sql.id(c)))})`.execute(q);
}

/** Adds what is missing (tables, columns, indexes), never removes anything: the repair of a new version */
export async function repairTablesIn(q: Q, schema: string, defs: readonly TableDef[]): Promise<string[]> {
  const done: string[] = [];
  const existing = await columnsIn(q, schema);
  for (const def of defs) {
    const cols = existing.get(def.name);
    if (!cols) {
      await createTableIn(q, schema, def);
      done.push(`table ${def.name}`);
      continue;
    }
    for (const c of def.columns) {
      if (cols.has(c.name)) continue;
      // Like the repair of the main database: a column added to a table with rows allows null when it has no default
      const type = columnType(c.type);
      const parts = [sql.id(c.name), typeof type === 'string' ? sql.raw(type) : type];
      if (c.default !== undefined) parts.push(sql`default ${sql.lit(c.default)}`, ...(c.nullable ? [] : [sql`not null`]));
      await sql`alter table ${sql.id(schema, def.name)} add column ${sql.join(parts, sql` `)}`.execute(q);
      done.push(`column ${def.name}.${c.name}`);
    }
    for (const idx of def.indexes ?? []) {
      const r = await sql<{ n: number }>`select count(*)::int as n from pg_indexes where schemaname = ${schema} and tablename = ${def.name} and indexname = ${idx.name}`.execute(q);
      if (Number(r.rows[0]?.n ?? 0) > 0) continue;
      await sql`create ${idx.unique ? sql`unique index` : sql`index`} ${sql.id(idx.name)} on ${sql.id(schema, def.name)} (${sql.join(idx.columns.map((col) => sql.id(col)))})`.execute(q);
      done.push(`index ${idx.name}`);
    }
  }
  return done;
}

/** Columns of every table of a schema */
export async function columnsIn(q: Q, schema: string): Promise<Map<string, Set<string>>> {
  const r = await sql<{ t: string; c: string }>`select table_name as t, column_name as c from information_schema.columns where table_schema = ${schema}`.execute(q);
  const out = new Map<string, Set<string>>();
  for (const row of r.rows) {
    const set = out.get(row.t) ?? new Set<string>();
    set.add(row.c);
    out.set(row.t, set);
  }
  return out;
}

export async function schemaExists(q: Q, schema: string): Promise<boolean> {
  const r = await sql<{ n: number }>`select count(*)::int as n from pg_namespace where nspname = ${schema}`.execute(q);
  return Number(r.rows[0]?.n ?? 0) > 0;
}

/** What the definitions expect and a schema lacks (null: nothing) */
export async function missingInSchema(q: Q, schema: string, defs: readonly TableDef[]): Promise<{ table: string; column: string | null } | null> {
  const existing = await columnsIn(q, schema);
  for (const def of defs) {
    const cols = existing.get(def.name);
    if (!cols) return { table: def.name, column: null };
    for (const c of def.columns) if (!cols.has(c.name)) return { table: def.name, column: c.name };
  }
  return null;
}

export interface TableSum {
  rows: number;
  /** Order-independent sum of a hash of every row (as text: it does not fit a JavaScript number) */
  sum: string;
}

/**
 * Rows and an order-independent checksum of a table: the sum of the first 60 bits of the MD5 of
 * each row as JSON. Two tables with the same rows (same types) give the same result.
 */
export async function checksumTable(q: Q, schema: string, table: string): Promise<TableSum> {
  const r = await sql<{ n: number; h: string }>`select count(*)::bigint as n, coalesce(sum(('x' || substr(md5(to_jsonb(t)::text), 1, 15))::bit(60)::bigint::numeric), 0)::text as h from ${sql.id(schema, table)} as t`.execute(q);
  return { rows: Number(r.rows[0]?.n ?? 0), sum: r.rows[0]?.h ?? '0' };
}

/** Column of a «serial» (identity) column of a table, if it has one */
export const serialColumn = (def: TableDef): string | null => def.columns.find((c) => c.type === 'serial')?.name ?? null;

/** Columns holding a 64-character uid */
export const uidColumns = (def: TableDef): string[] => def.columns.filter((c) => c.type === 'id').map((c) => c.name);

/** Inserts rows given as JSON texts (the output of to_jsonb) into a table of a schema */
export async function insertJsonRows(q: Q, schema: string, def: TableDef, rows: readonly string[]): Promise<number> {
  if (!rows.length) return 0;
  const cols = sql.join(def.columns.map((c) => sql.id(c.name)));
  const r = await sql`insert into ${sql.id(schema, def.name)} (${cols}) select ${cols} from jsonb_populate_recordset(null::${sql.id(schema, def.name)}, ${`[${rows.join(',')}]`}::jsonb)`.execute(q);
  return Number(r.numAffectedRows ?? 0n);
}

/** Splits rows into groups of at most `maxRows` rows and about `maxBytes` bytes (a row alone may exceed it) */
export function chunkRows(rows: readonly string[], maxRows: number, maxBytes: number): string[][] {
  const out: string[][] = [];
  let cur: string[] = [];
  let bytes = 0;
  for (const r of rows) {
    if (cur.length && (cur.length >= maxRows || bytes + r.length > maxBytes)) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(r);
    bytes += r.length;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Sets the sequence of a serial column after its rows were loaded (the next id follows the largest) */
export async function syncSequence(q: Q, schema: string, def: TableDef): Promise<void> {
  const col = serialColumn(def);
  if (!col) return;
  await sql`select setval(pg_get_serial_sequence(${`${quoteIdent(schema)}.${quoteIdent(def.name)}`}, ${col}), coalesce((select max(${sql.id(col)}) from ${sql.id(schema, def.name)}), 0) + 1, false)`.execute(q);
}

/** The sequence of a serial column of a table (null: the column has none) */
async function sequenceOf(q: Q, schema: string, def: TableDef, col: string): Promise<string | null> {
  const r = await sql<{ s: string | null }>`select pg_get_serial_sequence(${`${quoteIdent(schema)}.${quoteIdent(def.name)}`}, ${col}) as s`.execute(q);
  return r.rows[0]?.s ?? null;
}

/**
 * After a restore, a serial column never hands out an id that was used before it: the sequence of
 * the restored table continues above its own rows AND above the sequence of the table it replaced
 * (moved to `previousSchema`). An id that existed only after the backup point is never given to
 * another row (an account, a token): nothing kept elsewhere under that id (a session, a cache of
 * another replica, a link) can ever name a different row.
 */
export async function keepSequenceAhead(q: Q, schema: string, def: TableDef, previousSchema: string): Promise<void> {
  const col = serialColumn(def);
  if (!col) return;
  const now = await sequenceOf(q, schema, def, col);
  if (!now) return;
  const before = await sequenceOf(q, previousSchema, def, col);
  const previousNext = before ? sql`(select case when is_called then last_value + 1 else last_value end from ${sql.raw(before)})` : sql`1`;
  await sql`select setval(${now}, greatest(coalesce((select max(${sql.id(col)}) from ${sql.id(schema, def.name)}), 0) + 1, ${previousNext}), false)`.execute(q);
}

/** The next value of a serial column is above every id already used */
export async function sequenceIsAhead(q: Q, schema: string, def: TableDef): Promise<boolean> {
  const col = serialColumn(def);
  if (!col) return true;
  const seq = await sql<{ s: string | null }>`select pg_get_serial_sequence(${`${quoteIdent(schema)}.${quoteIdent(def.name)}`}, ${col}) as s`.execute(q);
  const name = seq.rows[0]?.s;
  if (!name) return false;
  const r = await sql<{ ok: boolean }>`select (select case when is_called then last_value + 1 else last_value end from ${sql.raw(name)}) > coalesce((select max(${sql.id(col)}) from ${sql.id(schema, def.name)}), 0) as ok`.execute(q);
  return r.rows[0]?.ok === true;
}

/** A PostgreSQL identifier quoted (for the few functions that take a name as text) */
export const quoteIdent = (name: string): string => `"${name.replace(/"/g, '""')}"`;
