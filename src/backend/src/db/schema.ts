import type { ColumnType, Generated } from 'kysely';

/**
 * Database schema v5 (the same on PostgreSQL, MySQL and MariaDB). A new instance: there is no
 * migration from older versions.
 *
 * Single source of truth: the migration creates the tables from here and the repair at start-up
 * compares the real database against it (adding missing tables, columns or indexes).
 *
 * Portable conventions: 64-character uids, dates as ISO text (UTC), native booleans (MySQL returns
 * them as 0/1: the repositories normalize them), documents as JSON text, files as binary columns
 * (through the blob store, so they can move to an S3-compatible service in a future instance).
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

/**
 * A foreign key (AP2_UID_DB): created by the migration and the start-up repair of the main database,
 * DEFERRABLE INITIALLY DEFERRED (checked at commit, so a transaction may replace a parent and its
 * children in any order, and the portable import keeps its table order). Never ON DELETE CASCADE:
 * the services delete the children explicitly. The backup copy does not carry them (it replays rows).
 */
export interface ForeignKeyDef {
  name: string;
  columns: string[];
  references: { table: string; columns: string[] };
}

export interface TableDef {
  name: string;
  columns: ColumnDef[];
  primaryKey: string[];
  indexes?: IndexDef[];
  foreignKeys?: ForeignKeyDef[];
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
      c('route', 'key'),
      /** running · done · failed · abandoned */
      c('status', 'short'),
      opt('http_status', 'int'),
      opt('result', 'longtext'),
      c('created_at', 'ts'),
      c('updated_at', 'ts'),
      /** v8 (AP2_DB_ESCRITURAS): SHA-256 of the method, route and body; the same id with another body is refused */
      opt('fingerprint', 'key'),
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

/**
 * v8 · offline (AP2_DISPOSITIVO_UUID, AP2_DISPOSITIVO_AUTH, AP2_VISTA_DISPOSITIVO, AP2_OFFLINE_SINCRONIZAR):
 * the devices of every account, their own view preferences per plan, and the last confirmed point
 * of access of each device (the anchor of the six-hour rule).
 */
export const V8_OFFLINE_TABLES: readonly TableDef[] = [
  {
    /** An installation or browser profile of an account: the uuid is unique (it never changes owner) */
    name: 'devices',
    columns: [c('uuid', 'key'), c('user_id', 'bigint'), opt('label', 'name'), opt('platform', 'short'), c('created_at', 'ts'), opt('last_seen_at', 'ts')],
    primaryKey: ['uuid'],
    indexes: [{ name: 'devices_user_idx', columns: ['user_id', 'created_at'] }],
  },
  {
    /** View preferences of one device for one plan (versioned apart from the plan) */
    name: 'device_prefs',
    columns: [c('user_id', 'bigint'), c('device_uuid', 'key'), c('plan_uid', 'id'), c('version', 'int', { default: 1 }), c('data', 'text'), c('updated_at', 'ts')],
    primaryKey: ['device_uuid', 'plan_uid'],
    indexes: [{ name: 'device_prefs_user_idx', columns: ['user_id'] }],
  },
  {
    /** Last anchor issued to a device for a plan (server time, revision and epoch) */
    name: 'sync_anchors',
    columns: [c('user_id', 'bigint'), c('device_uuid', 'key'), c('plan_uid', 'id'), c('server_time', 'ts'), c('rev', 'bigint'), c('epoch', 'key'), c('updated_at', 'ts')],
    primaryKey: ['device_uuid', 'plan_uid'],
    indexes: [{ name: 'sync_anchors_user_idx', columns: ['user_id'] }],
  },
];

/**
 * v8 backup subsystem (AP2_BACKUP_*, see backend/src/backup). These tables are never copied to the
 * backup nor replaced by a restore: they describe the copy itself.
 *  · backup_txn / backup_journal: the change capture. Triggers on every other table write one
 *    journal row per changed row and one marker per transaction; a deferred constraint trigger
 *    gives the marker its commit sequence at commit time (under a global advisory lock), so the
 *    sequence follows the real commit order and rolled-back transactions leave nothing.
 *  · backup_state: the state machine (disabled · rebuilding · available), the worker's lease and a
 *    mirror of the checkpoint (the authoritative checkpoint lives in the backup database).
 *  · backup_tasks: admin requests (enable, reclone, restore) and their progress and result.
 *  · backup_incidents: stalls of the copy (code, checkpoint, affected table/record, diagnostic id).
 *  · backup_alerts: the durable queue of e-mails, one key per stall and 6-hour interval.
 *  · maintenance_barrier: the write barrier every API replica reads during a restore.
 */
export const BACKUP_TABLES: readonly TableDef[] = [
  {
    name: 'backup_txn',
    columns: [c('txid', 'bigint'), opt('commit_seq', 'bigint'), c('created_at', 'ts'), opt('committed_at', 'ts')],
    primaryKey: ['txid'],
    indexes: [{ name: 'backup_txn_seq_uq', columns: ['commit_seq'], unique: true }],
  },
  {
    name: 'backup_journal',
    columns: [
      c('id', 'serial'),
      c('txid', 'bigint'),
      c('tbl', 'key'),
      /** I (insert) · U (update) · D (delete) · T (truncate) */
      c('op', 'short'),
      /** Primary key before the change (U, D) and after it (I, U), as JSON */
      opt('old_key', 'text'),
      opt('new_key', 'text'),
      /** The whole row after the change (I, U), as JSON */
      opt('image', 'longtext'),
    ],
    primaryKey: ['id'],
    indexes: [{ name: 'backup_journal_txid_idx', columns: ['txid', 'id'] }],
  },
  {
    name: 'backup_state',
    columns: [
      c('id', 'key'),
      c('mode', 'short', { default: 'disabled' }),
      c('generation', 'int', { default: 0 }),
      opt('verified_at', 'ts'),
      c('last_applied_seq', 'bigint', { default: 0 }),
      opt('last_applied_at', 'ts'),
      c('last_batch_rows', 'int', { default: 0 }),
      c('pruned_upto', 'bigint', { default: 0 }),
      opt('retry_requested_at', 'ts'),
      opt('worker_id', 'key'),
      opt('lease_until', 'ts'),
      opt('heartbeat_at', 'ts'),
      c('updated_at', 'ts'),
    ],
    primaryKey: ['id'],
  },
  {
    name: 'backup_tasks',
    columns: [
      c('id', 'key'),
      /** Order of creation (two requests may share a timestamp) */
      c('seq', 'serial'),
      /** enable · reclone · restore */
      c('kind', 'short'),
      /** pending · running · done · failed · cancelled */
      c('status', 'short'),
      c('requested_by', 'name'),
      c('requested_at', 'ts'),
      opt('started_at', 'ts'),
      opt('finished_at', 'ts'),
      opt('params', 'text'),
      opt('progress', 'text'),
      opt('result', 'text'),
      opt('error', 'text'),
    ],
    primaryKey: ['id'],
    indexes: [{ name: 'backup_tasks_status_idx', columns: ['status', 'seq'] }],
  },
  {
    name: 'backup_incidents',
    columns: [
      c('id', 'key'),
      /** incompatible · unreachable · failed */
      c('kind', 'short'),
      c('code', 'key'),
      opt('sqlstate', 'short'),
      c('started_at', 'ts'),
      c('last_attempt_at', 'ts'),
      c('attempts', 'int', { default: 1 }),
      c('checkpoint_seq', 'bigint'),
      opt('failed_seq', 'bigint'),
      opt('table_name', 'key'),
      opt('record', 'name'),
      opt('operation', 'short'),
      opt('column_name', 'key'),
      opt('constraint_name', 'name'),
      opt('last_success_at', 'ts'),
      c('diagnostic_id', 'key'),
      /** A stall worth telling the admin about (an unreachable backup only after a grace time) */
      c('confirmed', 'bool', { default: false }),
      opt('resolved_at', 'ts'),
      /** recovered · disabled · recloned · restored */
      opt('resolution', 'short'),
    ],
    primaryKey: ['id'],
    indexes: [{ name: 'backup_incidents_started_idx', columns: ['started_at'] }],
  },
  {
    name: 'backup_alerts',
    columns: [
      c('alert_key', 'key'),
      c('incident_id', 'key'),
      c('interval_index', 'int'),
      c('due_at', 'ts'),
      /** pending · sending · sent · failed · cancelled · expired · unknown */
      c('status', 'short'),
      c('attempts', 'int', { default: 0 }),
      opt('last_error', 'name'),
      opt('sent_at', 'ts'),
      c('updated_at', 'ts'),
    ],
    primaryKey: ['alert_key'],
    indexes: [{ name: 'backup_alerts_incident_idx', columns: ['incident_id', 'interval_index'] }],
  },
  {
    name: 'maintenance_barrier',
    columns: [c('id', 'key'), c('active', 'bool', { default: false }), c('reason', 'short'), opt('task_id', 'key'), c('started_at', 'ts'), c('expires_at', 'ts'), c('retry_after_s', 'int')],
    primaryKey: ['id'],
  },
];

/** Tables of the backup subsystem itself: excluded from the capture, the clone and the restore */
export const BACKUP_TABLE_NAMES: ReadonlySet<string> = new Set(BACKUP_TABLES.map((t) => t.name));

/**
 * Tables of the v8 services (AP2_S3_*, AP2_AVATAR_*, AP2_CORREO_*): the catalog of stored objects and
 * their references, the deletion queue and log, avatars, the mail settings of the panel, their
 * verification codes and the durable outbox of e-mails.
 */
export const SERVICES_TABLES: readonly TableDef[] = [
  {
    /** Every object of the file storage (S3), identified by its store and key (AP2_S3_REFERENCIAS) */
    name: 'storage_objects',
    columns: [
      c('id', 'serial'),
      /** Fingerprint of the store (endpoint, bucket, prefix) the key belongs to */
      c('store', 'key'),
      c('object_key', 'name'),
      /** Owner (the account whose folder holds it); null for an object found in the store only */
      opt('user_id', 'bigint'),
      opt('user_uid', 'id'),
      /** document · thumbnail · avatar · stray */
      c('kind', 'short'),
      /** SHA-256 of the stored bytes (hex) */
      c('sha256', 'key'),
      c('size', 'bigint', { default: 0 }),
      c('content_type', 'short'),
      opt('etag', 'name'),
      /** pending · available · review · deleting */
      c('state', 'short'),
      /** A thumbnail points to its original */
      opt('original_id', 'bigint'),
      c('created_at', 'ts'),
      c('updated_at', 'ts'),
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'storage_objects_key_uq', columns: ['store', 'object_key'], unique: true },
      { name: 'storage_objects_state_idx', columns: ['state', 'updated_at'] },
      { name: 'storage_objects_user_idx', columns: ['user_id'] },
      { name: 'storage_objects_original_idx', columns: ['original_id'] },
    ],
  },
  {
    /** Who uses each object: an attachment (file or thumbnail), an avatar… (AP2_S3_REFERENCIAS) */
    name: 'storage_refs',
    columns: [c('object_id', 'bigint'), c('entity_kind', 'short'), c('entity_uid', 'id'), c('role', 'short'), opt('user_id', 'bigint'), c('created_at', 'ts')],
    primaryKey: ['object_id', 'entity_kind', 'entity_uid', 'role'],
    indexes: [{ name: 'storage_refs_entity_idx', columns: ['entity_kind', 'entity_uid'] }],
  },
  {
    /** Deletions of stored objects: the queue (pending, retried) and the log of their results (AP2_S3_RECORTAR) */
    name: 'storage_deletions',
    columns: [
      c('id', 'serial'),
      opt('object_id', 'bigint'),
      c('store', 'key'),
      c('object_key', 'name'),
      /** purge · attachment-removed · avatar-replaced · account-deleted · registration-expired… */
      c('reason', 'short'),
      opt('run_id', 'key'),
      /** pending · deleted · skipped · failed */
      c('status', 'short'),
      c('attempts', 'int', { default: 0 }),
      opt('detail', 'text'),
      c('next_attempt_at', 'ts'),
      c('created_at', 'ts'),
      c('updated_at', 'ts'),
      opt('done_at', 'ts'),
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'storage_deletions_status_idx', columns: ['status', 'next_attempt_at'] },
      { name: 'storage_deletions_object_idx', columns: ['object_id'] },
      { name: 'storage_deletions_run_idx', columns: ['run_id'] },
    ],
  },
  {
    /** Purges of the administration (AP2_S3_RECORTAR): the previewed candidates a confirmation applies */
    name: 'storage_purge_runs',
    columns: [
      c('run_id', 'key'),
      opt('admin', 'name'),
      /** preview · running · done */
      c('status', 'short'),
      /** JSON: the references of the previewed candidates («o<id>» or «k<key>») */
      c('refs', 'longtext'),
      c('total', 'int', { default: 0 }),
      c('bytes', 'bigint', { default: 0 }),
      c('created_at', 'ts'),
      c('expires_at', 'ts'),
      opt('finished_at', 'ts'),
    ],
    primaryKey: ['run_id'],
    indexes: [{ name: 'storage_purge_runs_created_idx', columns: ['created_at'] }],
  },
  {
    /** The single active avatar of an account (AP2_AVATAR_REEMPLAZAR): rev grows with every change */
    name: 'user_avatars',
    /** object_key repeats the key of the object (the backup's retention and restore checks read key columns) */
    columns: [c('user_id', 'bigint'), opt('object_id', 'bigint'), opt('object_key', 'name'), c('rev', 'int', { default: 0 }), c('updated_at', 'ts')],
    primaryKey: ['user_id'],
  },
  {
    /** Pictures uploaded with a request for an account, used once by the request (AP2_AVATAR_ALTA) */
    name: 'registration_avatars',
    columns: [c('token_hash', 'key'), c('user_uid', 'id'), c('object_id', 'bigint'), c('created_at', 'ts'), c('expires_at', 'ts'), opt('used_at', 'ts')],
    primaryKey: ['token_hash'],
    indexes: [{ name: 'registration_avatars_expires_idx', columns: ['expires_at'] }],
  },
  {
    /** The SMTP server and sender set in the administration (AP2_CORREO_PANEL): one row (id 1) */
    name: 'mail_settings',
    columns: [
      c('id', 'int'),
      c('enabled', 'bool', { default: false }),
      c('host', 'name'),
      c('port', 'int'),
      /** none · starttls · tls */
      c('security', 'short'),
      c('auth_user', 'name', { default: '' }),
      /** Encrypted with the key of SECRETS_KEY (never the password itself) */
      opt('auth_password_enc', 'text'),
      c('from_address', 'name', { default: '' }),
      c('from_name', 'name', { default: '' }),
      /** Revision of the SMTP and sender data (a verification belongs to one revision) */
      c('revision', 'int', { default: 1 }),
      /** Every save */
      c('version', 'int', { default: 1 }),
      opt('verified_revision', 'int'),
      opt('verified_at', 'ts'),
      opt('verified_to', 'name'),
      opt('updated_by', 'name'),
      c('updated_at', 'ts'),
    ],
    primaryKey: ['id'],
  },
  {
    /** Codes sent by «Test» (AP2_CORREO_VERIFICAR): only their hash, bound to a revision of the settings */
    name: 'mail_tests',
    columns: [
      c('attempt_id', 'key'),
      c('revision', 'int'),
      c('to_address', 'name'),
      c('code_hash', 'key'),
      c('attempts', 'int', { default: 0 }),
      c('created_at', 'ts'),
      c('expires_at', 'ts'),
      opt('consumed_at', 'ts'),
      opt('voided_at', 'ts'),
    ],
    primaryKey: ['attempt_id'],
    indexes: [{ name: 'mail_tests_created_idx', columns: ['created_at'] }],
  },
  {
    /** Every logical e-mail, once (a unique key per transition or operation), with its delivery state (AP2_CORREO_CUENTAS) */
    name: 'mail_outbox',
    columns: [
      c('id', 'serial'),
      c('dedupe_key', 'name'),
      /** request-received · admin-request · approved · created · test · password-reset · message · alert */
      c('kind', 'short'),
      c('to_address', 'name'),
      /** The address in lower case (the daily limit per address) */
      c('to_key', 'name'),
      opt('locale', 'short'),
      /** JSON: subject, text and html (never a password) */
      c('payload', 'longtext'),
      /** pending · sending · sent · failed · ambiguous · blocked · limited */
      c('status', 'short'),
      c('attempts', 'int', { default: 0 }),
      /** transient · definitive · ambiguous */
      opt('error_kind', 'short'),
      opt('last_error', 'text'),
      opt('provider_id', 'name'),
      opt('settings_revision', 'int'),
      c('next_attempt_at', 'ts'),
      opt('lease_until', 'ts'),
      c('created_at', 'ts'),
      c('updated_at', 'ts'),
      opt('sent_at', 'ts'),
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'mail_outbox_dedupe_uq', columns: ['dedupe_key'], unique: true },
      { name: 'mail_outbox_status_idx', columns: ['status', 'next_attempt_at'] },
      { name: 'mail_outbox_to_idx', columns: ['to_key', 'created_at'] },
    ],
  },
];

/** A foreign key by uid to the projection of the plan elements (AP2_UID_DB) */
const toElement = (table: string, column: string): ForeignKeyDef => ({ name: `${table}_${column}_fk`, columns: ['user_id', column], references: { table: 'plan_elements', columns: ['user_id', 'uid'] } });

/**
 * v8 · API platform (server area): the identity projection of the plan (AP2_UID_DB), progress
 * history (AP2_FORZAR_ESTADO, AP2_REC_CUMPLIMIENTO, AP2_MATH_CADUCIDAD), atomic XOR occupancy
 * (AP2_BLOQUEO_EVAL), durable timer and reminder jobs (AP2_TIMERS_AUTO, AP2_REC_NOTIFICAR), staged
 * proposals of uploads and assistants (AP2_DOCX_VALIDAR_CAMBIOS), search documents
 * (AP2_BUSCADOR_INDICE) and drafts of the assistant document (AP2_DOC_BORRADORES).
 */
export const V8_SERVER_TABLES: readonly TableDef[] = [
  {
    /**
     * Every element of a plan by uid (plan, tab, line, group, step: repeat instances included),
     * rewritten in the same transaction as every write of the plan. The unique (account, uid) and
     * (account, kind, key) rows are the database's last line of defence against duplicate
     * identities; progress, history, files and tab links point here by uid.
     */
    name: 'plan_elements',
    columns: [c('user_id', 'bigint'), c('uid', 'id'), c('kind', 'short'), c('element_key', 'key'), opt('parent_uid', 'id')],
    primaryKey: ['user_id', 'uid'],
    indexes: [{ name: 'plan_elements_key_uq', columns: ['user_id', 'kind', 'element_key'], unique: true }],
  },
  {
    /** One result per occurrence of a recurring step (AP2_REC_CUMPLIMIENTO): a retry never makes a second row */
    name: 'occurrence_results',
    columns: [c('user_id', 'bigint'), c('node_uid', 'id'), c('occ_key', 'short'), c('status', 'short'), opt('at', 'ts'), c('updated_at', 'ts')],
    primaryKey: ['user_id', 'node_uid', 'occ_key'],
    foreignKeys: [toElement('occurrence_results', 'node_uid')],
  },
  {
    /** The final result of a closed period of an n-of-m goal (AP2_MATH_CADUCIDAD), apart from the occurrences */
    name: 'goal_periods',
    columns: [c('user_id', 'bigint'), c('node_uid', 'id'), c('period_key', 'short'), c('status', 'short'), c('successes', 'int'), c('opportunities', 'int'), c('closed_at', 'ts'), c('created_at', 'ts')],
    primaryKey: ['user_id', 'node_uid', 'period_key'],
    foreignKeys: [toElement('goal_periods', 'node_uid')],
  },
  {
    /** Audit of forced transitions, timer actions and automatic completions (AP2_FORZAR_ESTADO, AP2_TIMERS_*) */
    name: 'state_audit',
    columns: [
      c('id', 'serial'),
      c('user_id', 'bigint'),
      c('node_uid', 'id'),
      /** transition · timer · timer-action */
      c('kind', 'short'),
      /** Who: the username, or «system» for the timer job */
      c('actor', 'name'),
      opt('op_id', 'key'),
      c('from_state', 'short'),
      c('to_state', 'short'),
      /** JSON: the rules confirmed as exceptions */
      c('rules', 'text'),
      opt('reason', 'text'),
      c('effective_at', 'ts'),
      c('rev', 'bigint'),
      c('created_at', 'ts'),
    ],
    primaryKey: ['id'],
    indexes: [{ name: 'state_audit_node_idx', columns: ['user_id', 'node_uid', 'id'] }],
    foreignKeys: [toElement('state_audit', 'node_uid')],
  },
  {
    /** The single active occupant of an XOR group (AP2_BLOQUEO_EVAL): the primary key forbids a second one */
    name: 'xor_occupancy',
    columns: [c('user_id', 'bigint'), c('group_key', 'key'), c('occupant_uid', 'id'), c('since', 'ts')],
    primaryKey: ['user_id', 'group_key'],
    foreignKeys: [toElement('xor_occupancy', 'occupant_uid')],
  },
  {
    /** One durable job per timer cycle (AP2_TIMERS_AUTO): key «<uid>:<iteration>», claimed with FOR UPDATE SKIP LOCKED */
    name: 'timer_jobs',
    columns: [
      c('user_id', 'bigint'),
      c('job_key', 'name'),
      c('node_uid', 'id'),
      c('due_at', 'ts'),
      /** auto_complete · wait-time */
      c('source', 'short'),
      /** pending · done · cancelled · skipped */
      c('status', 'short'),
      c('attempts', 'int', { default: 0 }),
      opt('result', 'short'),
      c('created_at', 'ts'),
      c('updated_at', 'ts'),
      opt('done_at', 'ts'),
    ],
    primaryKey: ['user_id', 'job_key'],
    indexes: [{ name: 'timer_jobs_due_idx', columns: ['status', 'due_at'] }],
    foreignKeys: [toElement('timer_jobs', 'node_uid')],
  },
  {
    /** One durable reminder per occurrence + rule + channel (AP2_REC_NOTIFICAR, AP2_PUSH_ENVIAR): a unique logical delivery */
    name: 'reminder_jobs',
    columns: [
      c('user_id', 'bigint'),
      /** «<uid>@<occurrence>:<rule>:<channel>» */
      c('reminder_key', 'name'),
      c('node_uid', 'id'),
      c('occ_key', 'short'),
      c('rule', 'short'),
      c('channel', 'short'),
      c('due_at', 'ts'),
      /** pending · sending · sent · cancelled · failed */
      c('status', 'short'),
      c('attempts', 'int', { default: 0 }),
      c('next_attempt_at', 'ts'),
      opt('lease_until', 'ts'),
      opt('last_error', 'name'),
      opt('sent_at', 'ts'),
      c('created_at', 'ts'),
      c('updated_at', 'ts'),
    ],
    primaryKey: ['user_id', 'reminder_key'],
    indexes: [{ name: 'reminder_jobs_due_idx', columns: ['status', 'next_attempt_at'] }],
  },
  {
    /**
     * A staged delivery between its preview and its confirmation (AP2_DOCX_VALIDAR_CAMBIOS, AP2_IMPORTACION_QA):
     * bound to the account, the plan, the base revision and the digest of the bytes; the validated
     * document (with the uids the preview assigned) is what an apply writes, and the canonical manifest
     * of the changes is what the person approves. Used once, then its payload is dropped.
     */
    name: 'plan_proposals',
    columns: [
      c('id', 'key'),
      c('user_id', 'bigint'),
      c('plan_uid', 'id'),
      c('base_rev', 'bigint'),
      /** SHA-256 of the normalized names and the exact bytes of every file */
      c('digest', 'key'),
      /** SHA-256 of the canonical manifest */
      c('manifest_digest', 'key'),
      /** replace · modify */
      c('intent', 'short'),
      /** upload · assistant */
      c('source', 'short'),
      c('bytes', 'bigint'),
      /** JSON: the validated result of the preview (the document with its uids, mode, private sections, deletions, file names) */
      c('payload', 'longtext'),
      /** JSON: the canonical manifest (by uid, operation, field) */
      c('manifest', 'longtext'),
      c('created_at', 'ts'),
      c('expires_at', 'ts'),
      opt('used_at', 'ts'),
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'plan_proposals_user_idx', columns: ['user_id', 'created_at'] },
      { name: 'plan_proposals_expires_idx', columns: ['expires_at'] },
    ],
  },
  {
    /** One search document per step (AP2_BUSCADOR_INDICE): normalized texts (no accents, lower case), rewritten with the plan */
    name: 'search_docs',
    columns: [
      c('user_id', 'bigint'),
      c('node_uid', 'id'),
      c('line_uid', 'id'),
      c('kind', 'short'),
      c('title', 'name'),
      c('line_name', 'name'),
      /** JSON: uids of the tabs that show its line */
      c('tab_uids', 'text'),
      c('title_n', 'text'),
      c('line_n', 'text'),
      c('tabs_n', 'text'),
      /** Tags between «|», normalized: «|casa|banco|» */
      c('tags_n', 'text'),
      c('desc_n', 'longtext'),
      c('type_n', 'short'),
      c('position', 'int', { default: 0 }),
      /** Hash of the fields (unchanged documents are not rewritten) */
      c('sig', 'key'),
    ],
    primaryKey: ['user_id', 'node_uid'],
    indexes: [{ name: 'search_docs_line_idx', columns: ['user_id', 'line_uid'] }],
    foreignKeys: [toElement('search_docs', 'node_uid'), toElement('search_docs', 'line_uid')],
  },
  {
    /** The text being written for the assistant document, per account + flow (+ plan for an update) (AP2_DOC_BORRADORES) */
    name: 'assistant_drafts',
    columns: [c('user_id', 'bigint'), c('flow', 'short'), c('plan_uid', 'key', { default: '' }), c('text', 'longtext'), c('revision', 'int', { default: 1 }), c('created_at', 'ts'), c('updated_at', 'ts')],
    primaryKey: ['user_id', 'flow', 'plan_uid'],
  },
];

export const TABLES: readonly TableDef[] = [
  {
    name: 'app_settings',
    columns: [c('key', 'key'), c('value', 'longtext'), c('updated_at', 'ts')],
    primaryKey: ['key'],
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
      /** Head of the change log of the account (number and hash of the last change) */
      c('seq', 'bigint', { default: 0 }),
      c('seq_hash', 'key', { default: '' }),
      c('updated_at', 'ts'),
      /** v8 (AP2_UID_DB): the revision plan_elements was last rewritten for (another value: rebuilt on the next write) */
      c('elements_rev', 'bigint', { default: -1 }),
    ],
    primaryKey: ['user_id'],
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
      opt('choice', 'name'),
      opt('value', 'short'),
      c('iteration', 'int', { default: 0 }),
      opt('done_at', 'ts'),
      opt('failed_ack', 'ts'),
      /** Checked after its time had passed (confirmed by the user) */
      c('late', 'bool', { default: false }),
      c('version', 'int', { default: 1 }),
      c('updated_at', 'ts'),
      /** v7: items of its checklist that are done (JSON: item uid → when), APP_CHECKLIST */
      opt('checklist', 'longtext'),
      /** v8 progress fields of NodeRecord (JSON: phase, startedAt, phaseAt, chosen, discarded, closed, contributions, money, attempts, exception); occurrences live in occurrence_results */
      opt('progress_v8', 'longtext'),
    ],
    primaryKey: ['user_id', 'node_uid'],
    foreignKeys: [toElement('node_state', 'node_uid')],
  },
  {
    name: 'line_state',
    columns: [c('user_id', 'bigint'), c('line_uid', 'id'), c('collapsed', 'bool', { default: false }), c('version', 'int', { default: 1 }), c('updated_at', 'ts')],
    primaryKey: ['user_id', 'line_uid'],
    foreignKeys: [toElement('line_state', 'line_uid')],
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
    foreignKeys: [toElement('tabs', 'uid')],
  },
  {
    name: 'tab_lines',
    columns: [c('user_id', 'bigint'), c('tab_uid', 'id'), c('line_uid', 'id')],
    primaryKey: ['user_id', 'tab_uid', 'line_uid'],
    indexes: [{ name: 'tab_lines_line_idx', columns: ['user_id', 'line_uid'] }],
    foreignKeys: [toElement('tab_lines', 'line_uid'), { name: 'tab_lines_tab_fk', columns: ['user_id', 'tab_uid'], references: { table: 'tabs', columns: ['user_id', 'uid'] } }],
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
    foreignKeys: [toElement('attachments', 'owner_uid')],
  },
  {
    name: 'push_subscriptions',
    columns: [
      c('id', 'serial'),
      c('user_id', 'bigint'),
      c('endpoint_hash', 'key'),
      c('endpoint', 'text'),
      c('p256dh', 'name'),
      c('auth', 'name'),
      c('failures', 'int', { default: 0 }),
      c('created_at', 'ts'),
      c('updated_at', 'ts'),
      /** v8 (AP2_PUSH_SUSCRIPCION): the device the subscription belongs to (one per account + device) */
      opt('device_uuid', 'key'),
    ],
    primaryKey: ['id'],
    indexes: [
      { name: 'push_endpoint_uq', columns: ['endpoint_hash'], unique: true },
      { name: 'push_device_idx', columns: ['user_id', 'device_uuid'] },
      { name: 'push_user_idx', columns: ['user_id'] },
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
  ...V8_OFFLINE_TABLES,
  ...BACKUP_TABLES,
  ...SERVICES_TABLES,
  ...V8_SERVER_TABLES,
];

/* ───────── Kysely types (what queries see) ───────── */

type Ts = string;
/** MySQL returns booleans as 0/1 */
type Bool = ColumnType<boolean | number, boolean, boolean>;
type Big = ColumnType<number, number | undefined, number>;

export interface Database {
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
  plans: { user_id: number; uid: string; title: string; document: string; hash: string; rev: Big; seq: Big; seq_hash: ColumnType<string, string | undefined, string>; updated_at: Ts; elements_rev: ColumnType<number, number | undefined, number> };
  plan_backups: { user_id: number; reason: string; title: string; document: string; states: string; tabs: string; created_at: Ts };
  node_state: {
    user_id: number;
    node_uid: string;
    checked: Bool;
    choice: string | null;
    value: string | null;
    iteration: number;
    done_at: Ts | null;
    failed_ack: Ts | null;
    late: Bool;
    version: ColumnType<number, number | undefined, number>;
    updated_at: Ts;
    checklist: ColumnType<string | null, string | null | undefined, string | null>;
    progress_v8: ColumnType<string | null, string | null | undefined, string | null>;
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
    endpoint_hash: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    failures: ColumnType<number, number | undefined, number>;
    created_at: Ts;
    updated_at: Ts;
    device_uuid: ColumnType<string | null, string | null | undefined, string | null>;
  };
  notifications_sent: { user_id: number; nkey: string; sent_at: Ts };
  audit_log: { id: Generated<number>; at: Ts; user_id: number | null; username: string | null; action: string; detail: string; ip: string | null };
  ip_stats: { ip: string; requests: Big; first_seen: Ts; last_seen: Ts };
  ip_users: { ip: string; user_id: number; last_seen: Ts };
  operations: { user_id: number; op_id: string; route: string; status: string; http_status: number | null; result: string | null; created_at: Ts; updated_at: Ts; fingerprint: ColumnType<string | null, string | null | undefined, string | null> };
  notes: { uid: string; user_id: number; body: string; position: number; created_at: Ts; updated_at: Ts; archived_at: ColumnType<string | null, string | null | undefined, string | null> };
  shares: { id: Generated<number>; user_id: number; token: string; label: string | null; tabs: string; created_at: Ts; expires_at: Ts | null; revoked_at: Ts | null; last_seen_at: Ts | null };
  devices: { uuid: string; user_id: number; label: string | null; platform: string | null; created_at: Ts; last_seen_at: Ts | null };
  device_prefs: { user_id: number; device_uuid: string; plan_uid: string; version: ColumnType<number, number | undefined, number>; data: string; updated_at: Ts };
  sync_anchors: { user_id: number; device_uuid: string; plan_uid: string; server_time: Ts; rev: Big; epoch: string; updated_at: Ts };
  /* v8 backup subsystem (AP2_BACKUP_*) */
  backup_txn: { txid: number; commit_seq: number | null; created_at: Ts; committed_at: Ts | null };
  backup_journal: { id: Generated<number>; txid: number; tbl: string; op: string; old_key: string | null; new_key: string | null; image: string | null };
  backup_state: {
    id: string;
    mode: ColumnType<string, string | undefined, string>;
    generation: ColumnType<number, number | undefined, number>;
    verified_at: Ts | null;
    last_applied_seq: Big;
    last_applied_at: Ts | null;
    last_batch_rows: ColumnType<number, number | undefined, number>;
    pruned_upto: Big;
    retry_requested_at: Ts | null;
    worker_id: string | null;
    lease_until: Ts | null;
    heartbeat_at: Ts | null;
    updated_at: Ts;
  };
  backup_tasks: {
    id: string;
    seq: Generated<number>;
    kind: string;
    status: string;
    requested_by: string;
    requested_at: Ts;
    started_at: Ts | null;
    finished_at: Ts | null;
    params: string | null;
    progress: string | null;
    result: string | null;
    error: string | null;
  };
  backup_incidents: {
    id: string;
    kind: string;
    code: string;
    sqlstate: string | null;
    started_at: Ts;
    last_attempt_at: Ts;
    attempts: ColumnType<number, number | undefined, number>;
    checkpoint_seq: number;
    failed_seq: number | null;
    table_name: string | null;
    record: string | null;
    operation: string | null;
    column_name: string | null;
    constraint_name: string | null;
    last_success_at: Ts | null;
    diagnostic_id: string;
    confirmed: Bool;
    resolved_at: Ts | null;
    resolution: string | null;
  };
  backup_alerts: {
    alert_key: string;
    incident_id: string;
    interval_index: number;
    due_at: Ts;
    status: string;
    attempts: ColumnType<number, number | undefined, number>;
    last_error: string | null;
    sent_at: Ts | null;
    updated_at: Ts;
  };
  maintenance_barrier: { id: string; active: Bool; reason: string; task_id: string | null; started_at: Ts; expires_at: Ts; retry_after_s: number };
  storage_objects: {
    id: Generated<number>;
    store: string;
    object_key: string;
    user_id: number | null;
    user_uid: string | null;
    kind: string;
    sha256: string;
    size: Big;
    content_type: string;
    etag: string | null;
    state: string;
    original_id: number | null;
    created_at: Ts;
    updated_at: Ts;
  };
  storage_refs: { object_id: number; entity_kind: string; entity_uid: string; role: string; user_id: number | null; created_at: Ts };
  storage_deletions: {
    id: Generated<number>;
    object_id: number | null;
    store: string;
    object_key: string;
    reason: string;
    run_id: string | null;
    status: string;
    attempts: ColumnType<number, number | undefined, number>;
    detail: string | null;
    next_attempt_at: Ts;
    created_at: Ts;
    updated_at: Ts;
    done_at: Ts | null;
  };
  storage_purge_runs: { run_id: string; admin: string | null; status: string; refs: string; total: ColumnType<number, number | undefined, number>; bytes: Big; created_at: Ts; expires_at: Ts; finished_at: Ts | null };
  user_avatars: { user_id: number; object_id: number | null; object_key: ColumnType<string | null, string | null | undefined, string | null>; rev: ColumnType<number, number | undefined, number>; updated_at: Ts };
  registration_avatars: { token_hash: string; user_uid: string; object_id: number; created_at: Ts; expires_at: Ts; used_at: Ts | null };
  mail_settings: {
    id: number;
    enabled: Bool;
    host: string;
    port: number;
    security: string;
    auth_user: ColumnType<string, string | undefined, string>;
    auth_password_enc: string | null;
    from_address: ColumnType<string, string | undefined, string>;
    from_name: ColumnType<string, string | undefined, string>;
    revision: ColumnType<number, number | undefined, number>;
    version: ColumnType<number, number | undefined, number>;
    verified_revision: number | null;
    verified_at: Ts | null;
    verified_to: string | null;
    updated_by: string | null;
    updated_at: Ts;
  };
  mail_tests: {
    attempt_id: string;
    revision: number;
    to_address: string;
    code_hash: string;
    attempts: ColumnType<number, number | undefined, number>;
    created_at: Ts;
    expires_at: Ts;
    consumed_at: Ts | null;
    voided_at: Ts | null;
  };
  mail_outbox: {
    id: Generated<number>;
    dedupe_key: string;
    kind: string;
    to_address: string;
    to_key: string;
    locale: string | null;
    payload: string;
    status: string;
    attempts: ColumnType<number, number | undefined, number>;
    error_kind: string | null;
    last_error: string | null;
    provider_id: string | null;
    settings_revision: number | null;
    next_attempt_at: Ts;
    lease_until: Ts | null;
    created_at: Ts;
    updated_at: Ts;
    sent_at: Ts | null;
  };
  /* v8 · API platform (server area) */
  plan_elements: { user_id: number; uid: string; kind: string; element_key: string; parent_uid: string | null };
  occurrence_results: { user_id: number; node_uid: string; occ_key: string; status: string; at: Ts | null; updated_at: Ts };
  goal_periods: { user_id: number; node_uid: string; period_key: string; status: string; successes: number; opportunities: number; closed_at: Ts; created_at: Ts };
  state_audit: {
    id: Generated<number>;
    user_id: number;
    node_uid: string;
    kind: string;
    actor: string;
    op_id: string | null;
    from_state: string;
    to_state: string;
    rules: string;
    reason: string | null;
    effective_at: Ts;
    rev: Big;
    created_at: Ts;
  };
  xor_occupancy: { user_id: number; group_key: string; occupant_uid: string; since: Ts };
  timer_jobs: {
    user_id: number;
    job_key: string;
    node_uid: string;
    due_at: Ts;
    source: string;
    status: string;
    attempts: ColumnType<number, number | undefined, number>;
    result: string | null;
    created_at: Ts;
    updated_at: Ts;
    done_at: Ts | null;
  };
  reminder_jobs: {
    user_id: number;
    reminder_key: string;
    node_uid: string;
    occ_key: string;
    rule: string;
    channel: string;
    due_at: Ts;
    status: string;
    attempts: ColumnType<number, number | undefined, number>;
    next_attempt_at: Ts;
    lease_until: Ts | null;
    last_error: string | null;
    sent_at: Ts | null;
    created_at: Ts;
    updated_at: Ts;
  };
  plan_proposals: {
    id: string;
    user_id: number;
    plan_uid: string;
    base_rev: Big;
    digest: string;
    manifest_digest: string;
    intent: string;
    source: string;
    bytes: Big;
    payload: string;
    manifest: string;
    created_at: Ts;
    expires_at: Ts;
    used_at: Ts | null;
  };
  search_docs: {
    user_id: number;
    node_uid: string;
    line_uid: string;
    kind: string;
    title: string;
    line_name: string;
    tab_uids: string;
    title_n: string;
    line_n: string;
    tabs_n: string;
    tags_n: string;
    desc_n: string;
    type_n: string;
    position: ColumnType<number, number | undefined, number>;
    sig: string;
  };
  assistant_drafts: { user_id: number; flow: string; plan_uid: ColumnType<string, string | undefined, string>; text: string; revision: ColumnType<number, number | undefined, number>; created_at: Ts; updated_at: Ts };
}
