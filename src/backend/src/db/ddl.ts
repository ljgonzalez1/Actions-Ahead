import { sql, type ColumnDefinitionBuilder, type Kysely, type RawBuilder } from 'kysely';
import type { ColType, Database, ForeignKeyDef, IndexDef, TableDef } from './schema.ts';

/** Tables and indexes of the PostgreSQL schema (Action Plan runs only on PostgreSQL) */

export type AnyDb = Kysely<Database>;

type DataType = 'varchar(64)' | 'varchar(255)' | 'varchar(32)' | 'text' | 'boolean' | 'integer' | 'bigint' | 'bigserial' | RawBuilder<unknown>;

export function columnType(type: ColType): DataType {
  switch (type) {
    case 'id':
    case 'key':
      return 'varchar(64)';
    case 'name':
      return 'varchar(255)';
    case 'short':
    case 'ts':
      return 'varchar(32)';
    case 'text':
      return 'text';
    case 'longtext':
      return 'text';
    case 'bool':
      return 'boolean';
    case 'int':
      return 'integer';
    case 'bigint':
      return 'bigint';
    case 'serial':
      return 'bigserial';
    case 'blob':
      return sql`bytea`;
  }
}

function columnBuilder(def: TableDef, name: string, forAlter: boolean) {
  const col = def.columns.find((c) => c.name === name);
  return (cb: ColumnDefinitionBuilder): ColumnDefinitionBuilder => {
    if (!col) return cb;
    let b = cb;
    // A column added to a table with rows must allow null when it has no default
    const mustAllowNull = forAlter && col.default === undefined;
    if (!col.nullable && col.type !== 'serial' && !mustAllowNull) b = b.notNull();
    if (col.default !== undefined) b = b.defaultTo(col.default);
    if (!forAlter && def.primaryKey.length === 1 && def.primaryKey[0] === col.name) b = b.primaryKey();
    return b;
  };
}

export async function createTable(db: AnyDb, def: TableDef, name = def.name): Promise<void> {
  let b = db.schema.createTable(name).ifNotExists();
  for (const col of def.columns) b = b.addColumn(col.name, columnType(col.type), columnBuilder(def, col.name, false));
  if (def.primaryKey.length > 1) b = b.addPrimaryKeyConstraint(`${name}_pk`, def.primaryKey as never);
  await b.execute();
  for (const idx of def.indexes ?? []) await ensureIndex(db, name, idx);
}

export async function addColumn(db: AnyDb, def: TableDef, column: string): Promise<void> {
  const col = def.columns.find((c) => c.name === column);
  if (!col) return;
  await db.schema.alterTable(def.name).addColumn(col.name, columnType(col.type), columnBuilder(def, col.name, true)).execute();
}

export async function indexExists(db: AnyDb, table: string, index: string): Promise<boolean> {
  const r = await sql<{ n: number }>`select count(*)::int as n from pg_indexes where schemaname = current_schema() and tablename = ${table} and indexname = ${index}`.execute(db);
  return Number(r.rows[0]?.n ?? 0) > 0;
}

export async function ensureIndex(db: AnyDb, table: string, idx: IndexDef): Promise<boolean> {
  if (await indexExists(db, table, idx.name)) return false;
  let b = db.schema.createIndex(idx.name).on(table).columns(idx.columns as never);
  if (idx.unique) b = b.unique();
  await b.execute();
  return true;
}

export async function existingTables(db: AnyDb): Promise<Map<string, Set<string>>> {
  const tables = await db.introspection.getTables({ withInternalKyselyTables: false });
  return new Map(tables.map((t) => [t.name, new Set(t.columns.map((c) => c.name))]));
}

export async function foreignKeyExists(db: AnyDb, table: string, name: string): Promise<boolean> {
  const r = await sql<{ n: number }>`select count(*)::int as n from pg_constraint k join pg_class t on t.oid = k.conrelid join pg_namespace s on s.oid = t.relnamespace where s.nspname = current_schema() and t.relname = ${table} and k.conname = ${name} and k.contype = 'f'`.execute(db);
  return Number(r.rows[0]?.n ?? 0) > 0;
}

/**
 * A foreign key of the main database (REQ_UID_DB), deferrable and checked at commit. Rows that would
 * break it (a restore copies tables without their foreign keys) are left alone: the constraint is
 * added NOT VALID then, so new writes are checked while the old rows wait for the next write of
 * their account (which rewrites them). Returns whether it was created.
 */
export async function ensureForeignKey(db: AnyDb, table: string, fk: ForeignKeyDef): Promise<boolean> {
  if (await foreignKeyExists(db, table, fk.name)) return false;
  const cols = sql.join(fk.columns.map((c) => sql.id(c)));
  const refs = sql.join(fk.references.columns.map((c) => sql.id(c)));
  const add = (notValid: boolean) =>
    sql`alter table ${sql.id(table)} add constraint ${sql.id(fk.name)} foreign key (${cols}) references ${sql.id(fk.references.table)} (${refs}) deferrable initially deferred${notValid ? sql` not valid` : sql``}`.execute(db);
  try {
    await add(false);
  } catch {
    await add(true);
  }
  return true;
}
