/**
 * Contract of the PostgreSQL backup panel (AP2_BACKUP_*): GET /api/admin/backup and its actions.
 * Admin only. Every date is ISO 8601 (UTC). Nothing here carries row values: tables, columns,
 * constraints, operations and masked keys only.
 */

/** disabled: nothing is copied · rebuilding: a full clone is being made · available: copying, restorable */
export type BackupMode = 'disabled' | 'rebuilding' | 'available';

/** What the panel shows at a glance */
export type BackupHealth = 'unavailable' | 'disabled' | 'rebuilding' | 'up-to-date' | 'pending' | 'blocked' | 'recovered';

export type BackupTaskKind = 'enable' | 'reclone' | 'restore';
export type BackupTaskStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled';

/** I insert · U update · D delete · T truncate */
export type BackupOperation = 'I' | 'U' | 'D' | 'T';

export interface BackupFailureInfo {
  kind: 'incompatible' | 'unreachable' | 'failed';
  code: string;
  sqlstate: string | null;
  table: string | null;
  column: string | null;
  constraint: string | null;
  operation: string | null;
  record: string | null;
  failedSeq: number | null;
  detail: string | null;
  diagnosticId: string;
}

export interface BackupIncident {
  id: string;
  kind: BackupFailureInfo['kind'];
  code: string;
  sqlstate: string | null;
  startedAt: string;
  lastAttemptAt: string;
  attempts: number;
  /** The checkpoint the copy stays at (the last batch applied) */
  checkpointSeq: number;
  failedSeq: number | null;
  table: string | null;
  record: string | null;
  operation: string | null;
  column: string | null;
  constraint: string | null;
  lastSuccessAt: string | null;
  diagnosticId: string;
  /** Counted as a stall (e-mails): an unreachable backup only after a grace time */
  confirmed: boolean;
  resolvedAt: string | null;
  resolution: 'recovered' | 'disabled' | 'recloned' | 'restored' | null;
}

export interface BackupTaskProgress {
  phase: string;
  table?: string;
  done?: number;
  total?: number;
}

export interface BackupTask {
  id: string;
  kind: BackupTaskKind;
  status: BackupTaskStatus;
  requestedBy: string;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  progress: BackupTaskProgress | null;
  result: Record<string, unknown> | null;
  error: BackupFailureInfo | null;
}

export interface BackupPoint {
  generation: number;
  seq: number;
  /** When that batch (or clone) was applied */
  at: string | null;
}

export interface BackupStatus {
  /** BACKUP_* are set (otherwise the feature is unavailable) */
  configured: boolean;
  /** «host:port/name» of the backup database (no password) */
  target: string | null;
  /** The name the administrator types to confirm the target */
  targetName: string | null;
  mode: BackupMode;
  health: BackupHealth;
  generation: number;
  verifiedAt: string | null;
  worker: { alive: boolean; heartbeatAt: string | null };
  /** The last good copy */
  lastCopy: BackupPoint & { rows: number };
  /** Committed changes not in the backup yet */
  pending: { transactions: number; rows: number; oldestAt: string | null; newestAt: string | null };
  incident: BackupIncident | null;
  lastIncident: BackupIncident | null;
  /** The running task, or the last one */
  task: BackupTask | null;
  lastRestore: BackupTask | null;
  restore: { allowed: boolean; reason: string | null };
  returnPoint: { exists: boolean; createdAt: string | null };
  maintenance: { active: boolean; until: string | null };
  settings: { debounceMs: number; maxWaitMs: number | null; alertIntervalH: number };
}

/** GET /api/admin/backup/restore/preview: the point a restore would go back to and what it loses */
export interface BackupRestorePreview {
  point: BackupPoint;
  /** Committed changes after the point: lost by the restore */
  lost: { transactions: number; rows: number; since: string | null; newestAt: string | null };
  allowed: boolean;
  reason: string | null;
}

export interface BackupConfirmTargetRequest {
  /** The name of the backup database, typed by the administrator */
  confirmTarget: string;
}

export interface BackupRestoreRequest {
  point: { generation: number; seq: number };
  /** The administrator read that the changes after the point are lost */
  acknowledgeLoss: true;
  /** Restore even if some files the backup references are no longer in the storage */
  allowMissingObjects?: boolean;
}

export interface BackupTaskResponse {
  task: BackupTask | null;
  status: BackupStatus;
}
