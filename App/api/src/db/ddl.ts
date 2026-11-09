import { sql, type ColumnDefinitionBuilder, type Kysely, type RawBuilder } from 'kysely';
import type { Dialect } from './connection.ts';
import type { ColType, Database, IndexDef, TableDef } from './schema.ts';

/** Tables and indexes built the same way on PostgreSQL and MySQL/MariaDB */

export type AnyDb = Kysely<Database>;

type DataType = 'varchar(64)' | 'varchar(255)' | 'varchar(32)' | 'text' | 'boolean' | 'integer' | 'bigint' | 'bigserial' | RawBuilder<unknown>;

export function columnType(type: ColType, dialect: Dialect): DataType {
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
      return dialect === 'mysql' ? sql`longtext` : 'text';
    case 'bool':
      return 'boolean';
    case 'int':
      return 'integer';
    case 'bigint':
      return 'bigint';
    case 'serial':
      return dialect === 'postgres' ? 'bigserial' : 'bigint';
    case 'blob':
      return dialect === 'postgres' ? sql`bytea` : sql`longblob`;
  }
}

function columnBuilder(def: TableDef, name: string, dialect: Dialect, forAlter: boolean) {
  const col = def.columns.find((c) => c.name === name);
  return (cb: ColumnDefinitionBuilder): ColumnDefinitionBuilder => {
    if (!col) return cb;
    let b = cb;
    // A column added to a table with rows must allow null when it has no default
    const mustAllowNull = forAlter && col.default === undefined;
    if (!col.nullable && col.type !== 'serial' && !mustAllowNull) b = b.notNull();
    if (col.default !== undefined) b = b.defaultTo(col.default);
    if (col.type === 'serial' && dialect === 'mysql') b = b.autoIncrement();
    if (!forAlter && def.primaryKey.length === 1 && def.primaryKey[0] === col.name) b = b.primaryKey();
    return b;
  };
}

export async function createTable(db: AnyDb, def: TableDef, dialect: Dialect, name = def.name): Promise<void> {
  let b = db.schema.createTable(name).ifNotExists();
  for (const col of def.columns) b = b.addColumn(col.name, columnType(col.type, dialect), columnBuilder(def, col.name, dialect, false));
  if (def.primaryKey.length > 1) b = b.addPrimaryKeyConstraint(`${name}_pk`, def.primaryKey as never);
  if (dialect === 'mysql') b = b.modifyEnd(sql`engine=InnoDB default charset=utf8mb4 collate=utf8mb4_unicode_ci`);
  await b.execute();
  for (const idx of def.indexes ?? []) await ensureIndex(db, dialect, name, idx);
}

export async function addColumn(db: AnyDb, def: TableDef, column: string, dialect: Dialect): Promise<void> {
  const col = def.columns.find((c) => c.name === column);
  if (!col) return;
  await db.schema.alterTable(def.name).addColumn(col.name, columnType(col.type, dialect), columnBuilder(def, col.name, dialect, true)).execute();
}

export async function indexExists(db: AnyDb, dialect: Dialect, table: string, index: string): Promise<boolean> {
  if (dialect === 'postgres') {
    const r = await sql<{ n: number }>`select count(*)::int as n from pg_indexes where schemaname = current_schema() and tablename = ${table} and indexname = ${index}`.execute(db);
    return Number(r.rows[0]?.n ?? 0) > 0;
  }
  const r = await sql<{ n: number }>`select count(*) as n from information_schema.statistics where table_schema = database() and table_name = ${table} and index_name = ${index}`.execute(db);
  return Number(r.rows[0]?.n ?? 0) > 0;
}

export async function ensureIndex(db: AnyDb, dialect: Dialect, table: string, idx: IndexDef): Promise<boolean> {
  if (await indexExists(db, dialect, table, idx.name)) return false;
  let b = db.schema.createIndex(idx.name).on(table).columns(idx.columns as never);
  if (idx.unique) b = b.unique();
  await b.execute();
  return true;
}

export async function existingTables(db: AnyDb): Promise<Map<string, Set<string>>> {
  const tables = await db.introspection.getTables({ withInternalKyselyTables: false });
  return new Map(tables.map((t) => [t.name, new Set(t.columns.map((c) => c.name))]));
}
