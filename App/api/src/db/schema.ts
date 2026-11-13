import type { ColumnType, Generated } from 'kysely';

/**
 * The PostgreSQL schema for a fresh v8 instance. Versioned migrations and the backup worker
 * use these table definitions. Dates use UTC ISO text and plan documents use JSON text.
 * Attachment rows carry owned object keys. S3 stores the document and thumbnail bytes.
 *
 * Every user owns their plan, tabs, progress, changes and files (column user_id). The
 * administrator is a row of users with role «admin», whose credentials come from .env.
 */

export type ColType = 'id' | 'key' | 'name' | 'short' | 'text' | 'longtext' | 'bool' | 'int' | 'bigint' | 'serial' | 'blob' | 'ts';

export interface ColumnDef {
  name: string;
  type: ColType;
  nullable?: boolean;
  default?: string | number | boolean;
}

export interface IndexDef {
  name: string;
  columns: string[];
  unique?: boolean;
}

export interface TableDef {
  name: string;
  columns: ColumnDef[];
  primaryKey: string[];
  indexes?: IndexDef[];
}

const c = (name: string, type: ColType, extra: Omit<ColumnDef, 'name' | 'type'> = {}): ColumnDef => ({ name, type, ...extra });
const opt = (name: string, type: ColType): ColumnDef => c(name, type, { nullable: true });

/**
 * Tables added by version 7 (migration 0002_v7): changes that can be asked about, notes of the
 * user and shared links.
 */
export const V7_TABLES: readonly TableDef[] = [
  {
    /** Every change sent with «X-Op-Id»: its state and its answer, for a while (OPS) */
    name: 'operations',
    columns: [
      c('user_id', 'bigint'),
      c('op_id', 'key'),
      c('route', 'name'),
      opt('request_hash', 'id'),
      opt('committed_head', 'text'),
      /** running · done · failed · abandoned */
      c('status', 'short'),
      opt('http_status', 'int'),
      opt('result', 'longtext'),
      c('created_at', 'ts'),
      c('updated_at', 'ts'),
    ],
    primaryKey: ['user_id', 'op_id'],
    indexes: [{ name: 'operations_created_idx', columns: ['created_at'] }],
  },
  {
    /** Notes of a user (plain text), independent of the plan (APP_NOTAS) */
    name: 'notes',
    columns: [c('uid', 'id'), c('user_id', 'bigint'), c('body', 'longtext'), c('position', 'int', { default: 0 }), c('created_at', 'ts'), c('updated_at', 'ts'), opt('archived_at', 'ts')],
    primaryKey: ['uid'],
    indexes: [{ name: 'notes_user_idx', columns: ['user_id', 'position'] }],
  },
  {
    /** Read-only links to some tabs of a plan (APP_COMPARTIR, APP_REVOCAR) */
    name: 'shares',
    columns: [
      c('id', 'serial'),
      c('user_id', 'bigint'),
      /** 16 lowercase letters and digits, made with crypto (the link carries it) */
      c('token', 'key'),
      opt('label', 'name'),
      /** JSON: uids of the tabs it shows */
      c('tabs', 'text'),
      c('created_at', 'ts'),
      opt('expires_at', 'ts'),
      opt('revoked_at', 'ts'),
      opt('last_seen_at', 'ts'),
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'shares_token_uq', columns: ['token'], unique: true },
      { name: 'shares_user_idx', columns: ['user_id'] },
    ],
  },
];

export const V8_UPLOAD_TABLES: readonly TableDef[] = [
  {
    name: 'upload_preview_pages',
    columns: [c('user_id', 'bigint'), c('preview_id', 'id'), c('page_offset', 'int'), c('digest', 'id'), c('payload', 'longtext'), c('expires_at', 'ts')],
    primaryKey: ['user_id', 'preview_id', 'page_offset'],
    indexes: [{ name: 'upload_previews_expiry_idx', columns: ['expires_at'] }],
  },
  {
    name: 'assistant_drafts',
    columns: [c('user_id', 'bigint'), c('scope', 'id'), c('revision', 'id'), c('request', 'longtext'), c('structure', 'longtext')],
    primaryKey: ['user_id', 'scope'],
  },
];

export const V8_PUSH_JOBS: TableDef = {
  name: 'push_jobs',
  columns: [
    c('user_id', 'bigint'), c('device_id', 'key'), c('nkey', 'key'), c('scheduled_at', 'ts'), c('next_at', 'ts'),
    c('attempts', 'int', { default: 0 }), opt('lease_id', 'key'), opt('lease_until', 'ts'), opt('finished_at', 'ts'), opt('outcome', 'short'),
  ],
  primaryKey: ['user_id', 'device_id', 'nkey'],
  indexes: [{ name: 'push_jobs_due_idx', columns: ['finished_at', 'next_at', 'lease_until'] }],
};

export const V8_NODE_ATTEMPTS: TableDef = {
  name: 'node_attempts',
  columns: [
    c('id', 'serial'), c('user_id', 'bigint'), c('node_uid', 'id'), c('version', 'int'), c('attempt', 'int'), opt('started_at', 'ts'),
    c('ended_at', 'ts'), c('outcome', 'short'), c('state', 'longtext'),
  ],
  primaryKey: ['id'],
  indexes: [{ name: 'node_attempts_step_idx', columns: ['user_id', 'node_uid', 'id'] }],
};

export const TABLES: readonly TableDef[] = [
  {
    name: 'app_settings',
    columns: [c('key', 'key'), c('value', 'longtext'), c('updated_at', 'ts')],
    primaryKey: ['key'],
  },
  {
    name: 'avatar_objects',
    columns: [c('object_key', 'text'), c('owner_uid', 'id'), opt('retire_after', 'ts')],
    primaryKey: ['object_key'],
    indexes: [{ name: 'avatar_objects_retire_idx', columns: ['retire_after'] }],
  },
  {
    name: 'users',
    columns: [
      c('id', 'serial'),
      c('uid', 'id'),
      c('username', 'name'),
      c('username_key', 'name'),
      c('password_hash', 'name'),
      c('role', 'short'),
      c('status', 'short'),
      opt('first_names', 'name'),
      opt('last_names', 'name'),
      opt('birth_date', 'short'),
      opt('phone', 'short'),
      opt('email', 'name'),
      opt('email_key', 'name'),
      opt('avatar_key', 'text'),
      opt('admin_notes', 'text'),
      opt('locale', 'short'),
      opt('prefs', 'text'),
      c('api_access', 'bool', { default: false }),
      c('token_version', 'int', { default: 1 }),
      c('created_at', 'ts'),
      c('updated_at', 'ts'),
      opt('approved_at', 'ts'),
      opt('frozen_at', 'ts'),
      opt('last_login_at', 'ts'),
      opt('last_seen_at', 'ts'),
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'users_username_key_uq', columns: ['username_key'], unique: true },
      { name: 'users_uid_uq', columns: ['uid'], unique: true },
      { name: 'users_email_key_uq', columns: ['email_key'], unique: true },
      { name: 'users_status_idx', columns: ['status'] },
    ],
  },
  {
    name: 'mail_outbox',
    columns: [
      c('job_id', 'id'), c('request_hash', 'id'), c('kind', 'key'), opt('payload', 'longtext'),
      c('state', 'short'), c('created_at', 'ts'), c('updated_at', 'ts'),
    ],
    primaryKey: ['job_id'],
    indexes: [{ name: 'mail_outbox_pending_idx', columns: ['state', 'created_at'] }],
  },
  {
    name: 'api_tokens',
    columns: [
      c('id', 'serial'),
      c('user_id', 'bigint'),
      c('name', 'name'),
      c('prefix', 'short'),
      c('token_hash', 'key'),
      c('created_at', 'ts'),
      opt('last_used_at', 'ts'),
      opt('expires_at', 'ts'),
      opt('revoked_at', 'ts'),
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'api_tokens_hash_uq', columns: ['token_hash'], unique: true },
      { name: 'api_tokens_user_idx', columns: ['user_id'] },
    ],
  },
  {
    name: 'password_resets',
    columns: [c('id', 'serial'), c('user_id', 'bigint'), c('token_hash', 'key'), c('created_at', 'ts'), c('expires_at', 'ts'), opt('used_at', 'ts')],
    primaryKey: ['id'],
    indexes: [
      { name: 'password_resets_hash_uq', columns: ['token_hash'], unique: true },
      { name: 'password_resets_user_idx', columns: ['user_id'] },
    ],
  },
  {
    name: 'plans',
    columns: [
      c('user_id', 'bigint'),
      c('uid', 'id'),
      c('title', 'name'),
      c('document', 'longtext'),
      c('hash', 'short'),
      c('rev', 'bigint', { default: 0 }),
      c('epoch', 'int', { default: 0 }),
      c('has_timers', 'bool', { default: false }),
      /** Head of the change log of the account (number and hash of the last change) */
      c('seq', 'bigint', { default: 0 }),
      c('seq_hash', 'key', { default: '' }),
      c('updated_at', 'ts'),
    ],
    primaryKey: ['user_id'],
  },
  {
    name: 'offline_devices',
    columns: [c('user_id', 'bigint'), c('device_id', 'key'), c('registered_at', 'ts')],
    primaryKey: ['user_id', 'device_id'],
  },
  {
    name: 'plan_backups',
    columns: [c('user_id', 'bigint'), c('reason', 'short'), c('title', 'name'), c('document', 'longtext'), c('states', 'longtext'), c('tabs', 'longtext'), c('created_at', 'ts')],
    primaryKey: ['user_id'],
  },
  {
    name: 'node_state',
    columns: [
      c('user_id', 'bigint'),
      c('node_uid', 'id'),
      c('checked', 'bool', { default: false }),
      opt('phase', 'short'),
      opt('choice', 'name'),
      opt('decision', 'longtext'),
      opt('exceptions', 'longtext'),
      c('timer_paused', 'bool', { default: false }),
      opt('value', 'short'),
      c('iteration', 'int', { default: 0 }),
      opt('done_at', 'ts'),
      opt('started_at', 'ts'),
      opt('failed_ack', 'ts'),
      /** Checked after its time had passed (confirmed by the user) */
      c('late', 'bool', { default: false }),
      c('version', 'int', { default: 1 }),
      c('updated_at', 'ts'),
      /** v7: items of its checklist that are done (JSON: item uid → when), APP_CHECKLIST */
      opt('checklist', 'longtext'),
    ],
    primaryKey: ['user_id', 'node_uid'],
  },
  {
    name: 'line_state',
    columns: [c('user_id', 'bigint'), c('line_uid', 'id'), c('collapsed', 'bool', { default: false }), c('version', 'int', { default: 1 }), c('updated_at', 'ts')],
    primaryKey: ['user_id', 'line_uid'],
  },
  {
    name: 'tabs',
    columns: [
      c('user_id', 'bigint'),
      c('uid', 'id'),
      c('tab_key', 'short'),
      c('name', 'name'),
      opt('icon', 'short'),
      opt('color', 'short'),
      c('position', 'int', { default: 0 }),
      c('created_at', 'ts'),
      c('updated_at', 'ts'),
    ],
    primaryKey: ['user_id', 'uid'],
    indexes: [{ name: 'tabs_user_key_uq', columns: ['user_id', 'tab_key'], unique: true }],
  },
  {
    name: 'tab_lines',
    columns: [c('user_id', 'bigint'), c('tab_uid', 'id'), c('line_uid', 'id')],
    primaryKey: ['user_id', 'tab_uid', 'line_uid'],
    indexes: [{ name: 'tab_lines_line_idx', columns: ['user_id', 'line_uid'] }],
  },
  {
    name: 'changes',
    columns: [
      c('id', 'serial'),
      c('user_id', 'bigint'),
      c('seq', 'bigint'),
      c('hash', 'key'),
      c('kind', 'short'),
      c('payload', 'longtext'),
      /** Uids the change touched (to merge non-conflicting edits made on another device) */
      c('touched', 'longtext'),
      c('created_at', 'ts'),
    ],
    primaryKey: ['id'],
    indexes: [{ name: 'changes_user_seq_uq', columns: ['user_id', 'seq'], unique: true }],
  },
  {
    name: 'attachments',
    columns: [
      c('uid', 'id'),
      c('user_id', 'bigint'),
      // What the file is attached to: a step or a line (owner_uid is its uid)
      c('owner_kind', 'short'),
      c('owner_uid', 'id'),
      c('kind', 'short'),
      c('mime', 'short'),
      c('ext', 'short'),
      c('display_name', 'name'),
      c('stored_name', 'name'),
      c('size', 'bigint'),
      c('stored_size', 'bigint'),
      c('compression', 'short'),
      c('sha256', 'key'),
      opt('width', 'int'),
      opt('height', 'int'),
      opt('pages', 'int'),
      c('position', 'int', { default: 0 }),
      // Keys of the file and of its thumbnail in the object store (S3)
      c('object_key', 'name'),
      opt('thumb_key', 'name'),
      opt('thumb_size', 'int'),
      c('created_at', 'ts'),
    ],
    primaryKey: ['uid'],
    indexes: [{ name: 'attachments_user_owner_idx', columns: ['user_id', 'owner_kind', 'owner_uid'] }],
  },
  {
    name: 'push_subscriptions',
    columns: [
      c('id', 'serial'),
      c('user_id', 'bigint'),
      opt('device_id', 'key'),
      opt('expires_at', 'ts'),
      c('endpoint_hash', 'key'),
      c('endpoint', 'text'),
      c('p256dh', 'name'),
      c('auth', 'name'),
      c('failures', 'int', { default: 0 }),
      c('created_at', 'ts'),
      c('updated_at', 'ts'),
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'push_endpoint_uq', columns: ['endpoint_hash'], unique: true },
      { name: 'push_user_idx', columns: ['user_id'] },
      { name: 'push_device_uq', columns: ['user_id', 'device_id'], unique: true },
    ],
  },
  {
    name: 'notifications_sent',
    columns: [c('user_id', 'bigint'), c('nkey', 'name'), c('sent_at', 'ts')],
    primaryKey: ['user_id', 'nkey'],
  },
  {
    name: 'audit_log',
    columns: [c('id', 'serial'), c('at', 'ts'), opt('user_id', 'bigint'), opt('username', 'name'), c('action', 'short'), c('detail', 'text'), opt('ip', 'key')],
    primaryKey: ['id'],
    indexes: [{ name: 'audit_log_user_idx', columns: ['user_id', 'id'] }],
  },
  {
    name: 'ip_stats',
    columns: [c('ip', 'key'), c('requests', 'bigint', { default: 0 }), c('first_seen', 'ts'), c('last_seen', 'ts')],
    primaryKey: ['ip'],
    indexes: [{ name: 'ip_stats_seen_idx', columns: ['last_seen'] }],
  },
  {
    name: 'ip_users',
    columns: [c('ip', 'key'), c('user_id', 'bigint'), c('last_seen', 'ts')],
    primaryKey: ['ip', 'user_id'],
    indexes: [{ name: 'ip_users_user_idx', columns: ['user_id'] }],
  },
  ...V7_TABLES,
  ...V8_UPLOAD_TABLES,
  V8_PUSH_JOBS,
  V8_NODE_ATTEMPTS,
];

/* ───────── Kysely types (what queries see) ───────── */

type Ts = string;
type Bool = ColumnType<boolean | number, boolean, boolean>;
type Big = ColumnType<number, number | undefined, number>;

export interface Database {
  node_attempts: { id: Generated<number>; user_id: number; node_uid: string; version: number; attempt: number; started_at: Ts | null; ended_at: Ts; outcome: 'retry' | 'done'; state: string };
  upload_preview_pages: { user_id: number; preview_id: string; page_offset: number; digest: string; payload: string; expires_at: Ts };
  assistant_drafts: { user_id: number; scope: string; revision: string; request: string; structure: string };
  app_settings: { key: string; value: string; updated_at: Ts };
  users: {
    id: Generated<number>;
    uid: string;
    username: string;
    username_key: string;
    password_hash: string;
    role: string;
    status: string;
    first_names: string | null;
    last_names: string | null;
    birth_date: string | null;
    phone: string | null;
    email: string | null;
    email_key: string | null;
    avatar_key: string | null;
    admin_notes: string | null;
    locale: string | null;
    prefs: string | null;
    api_access: Bool;
    token_version: ColumnType<number, number | undefined, number>;
    created_at: Ts;
    updated_at: Ts;
    approved_at: Ts | null;
    frozen_at: Ts | null;
    last_login_at: Ts | null;
    last_seen_at: Ts | null;
  };
  avatar_objects: { object_key: string; owner_uid: string; retire_after: Ts | null };
  mail_outbox: { job_id: string; request_hash: string; kind: string; payload: string | null; state: string; created_at: Ts; updated_at: Ts };
  api_tokens: {
    id: Generated<number>;
    user_id: number;
    name: string;
    prefix: string;
    token_hash: string;
    created_at: Ts;
    last_used_at: Ts | null;
    expires_at: Ts | null;
    revoked_at: Ts | null;
  };
  password_resets: { id: Generated<number>; user_id: number; token_hash: string; created_at: Ts; expires_at: Ts; used_at: Ts | null };
  offline_devices: { user_id: number; device_id: string; registered_at: Ts };
  plans: { user_id: number; uid: string; title: string; document: string; hash: string; rev: Big; epoch: Generated<number>; has_timers: Generated<boolean>; seq: Big; seq_hash: ColumnType<string, string | undefined, string>; updated_at: Ts };
  plan_backups: { user_id: number; reason: string; title: string; document: string; states: string; tabs: string; created_at: Ts };
  node_state: {
    user_id: number;
    node_uid: string;
    checked: Bool;
    phase: ColumnType<string | null, string | null | undefined, string | null>;
    choice: string | null;
    decision: ColumnType<string | null, string | null | undefined, string | null>;
    exceptions: ColumnType<string | null, string | null | undefined, string | null>;
    timer_paused: ColumnType<boolean | number, boolean | undefined, boolean>;
    value: string | null;
    iteration: number;
    done_at: Ts | null;
    started_at: ColumnType<string | null, string | null | undefined, string | null>;
    failed_ack: Ts | null;
    late: Bool;
    version: ColumnType<number, number | undefined, number>;
    updated_at: Ts;
    checklist: ColumnType<string | null, string | null | undefined, string | null>;
  };
  line_state: { user_id: number; line_uid: string; collapsed: Bool; version: ColumnType<number, number | undefined, number>; updated_at: Ts };
  tabs: { user_id: number; uid: string; tab_key: string; name: string; icon: string | null; color: string | null; position: number; created_at: Ts; updated_at: Ts };
  tab_lines: { user_id: number; tab_uid: string; line_uid: string };
  changes: { id: Generated<number>; user_id: number; seq: number; hash: string; kind: string; payload: string; touched: string; created_at: Ts };
  attachments: {
    uid: string;
    user_id: number;
    owner_kind: string;
    owner_uid: string;
    kind: string;
    mime: string;
    ext: string;
    display_name: string;
    stored_name: string;
    size: number;
    stored_size: number;
    compression: string;
    sha256: string;
    width: number | null;
    height: number | null;
    pages: number | null;
    position: number;
    object_key: string;
    thumb_key: string | null;
    thumb_size: number | null;
    created_at: Ts;
  };
  push_subscriptions: {
    id: Generated<number>;
    user_id: number;
    device_id: ColumnType<string | null, string | null | undefined, string | null>;
    expires_at: ColumnType<Ts | null, Ts | null | undefined, Ts | null>;
    endpoint_hash: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    failures: ColumnType<number, number | undefined, number>;
    created_at: Ts;
    updated_at: Ts;
  };
  notifications_sent: { user_id: number; nkey: string; sent_at: Ts };
  push_jobs: {
    user_id: number; device_id: string; nkey: string; scheduled_at: Ts; next_at: Ts;
    attempts: ColumnType<number, number | undefined, number>;
    lease_id: ColumnType<string | null, string | null | undefined, string | null>;
    lease_until: ColumnType<Ts | null, Ts | null | undefined, Ts | null>;
    finished_at: ColumnType<Ts | null, Ts | null | undefined, Ts | null>;
    outcome: ColumnType<'sent' | 'cancelled' | 'failed' | null, 'sent' | 'cancelled' | 'failed' | null | undefined, 'sent' | 'cancelled' | 'failed' | null>;
  };
  audit_log: { id: Generated<number>; at: Ts; user_id: number | null; username: string | null; action: string; detail: string; ip: string | null };
  ip_stats: { ip: string; requests: Big; first_seen: Ts; last_seen: Ts };
  ip_users: { ip: string; user_id: number; last_seen: Ts };
  operations: { user_id: number; op_id: string; route: string; request_hash: ColumnType<string | null, string | null | undefined, string | null>; committed_head: ColumnType<string | null, string | null | undefined, string | null>; status: string; http_status: number | null; result: string | null; created_at: Ts; updated_at: Ts };
  notes: { uid: string; user_id: number; body: string; position: number; created_at: Ts; updated_at: Ts; archived_at: ColumnType<string | null, string | null | undefined, string | null> };
  shares: { id: Generated<number>; user_id: number; token: string; label: string | null; tabs: string; created_at: Ts; expires_at: Ts | null; revoked_at: Ts | null; last_seen_at: Ts | null };
}
