import { SECOND_MS } from '@plan/config';
import type { BackupHealth, BackupRestorePreview, BackupRestoreRequest, BackupStatus, BackupTask, BackupTaskResponse } from '@plan/core';
import { cleanLine } from '../lib/sanitize.ts';
import { json } from './api.ts';

/**
 * The PostgreSQL backup panel of the administration (AP2_BACKUP_*): its calls to the API and the
 * small decisions the panel makes from the state (what to show, which buttons, how often to ask
 * again). The state lives on the server; the panel only asks for it and sends the requests.
 */

/** A database name as typed: one line, trimmed, never longer than PostgreSQL allows */
const NAME_MAX = 63;

export const cleanTargetName = (typed: string): string => cleanLine(typed, NAME_MAX);

export const backupApi = {
  status: () => json<BackupStatus>('GET', '/api/admin/backup'),
  enable: (confirmTarget: string) => json<BackupTaskResponse>('POST', '/api/admin/backup/enable', { confirmTarget: cleanTargetName(confirmTarget) }, { ack: 'major' }),
  disable: () => json<BackupTaskResponse>('POST', '/api/admin/backup/disable', {}, { ack: 'major' }),
  reclone: (confirmTarget: string) => json<BackupTaskResponse>('POST', '/api/admin/backup/reclone', { confirmTarget: cleanTargetName(confirmTarget) }, { ack: 'major' }),
  retry: () => json<BackupTaskResponse>('POST', '/api/admin/backup/retry', {}, { ack: 'major' }),
  preview: () => json<BackupRestorePreview>('GET', '/api/admin/backup/restore/preview'),
  restore: (body: BackupRestoreRequest) => json<BackupTaskResponse>('POST', '/api/admin/backup/restore', body, { ack: 'major' }),
  discardReturnPoint: () => json<BackupTaskResponse>('DELETE', '/api/admin/backup/return-point', undefined, { ack: 'major' }),
};

/** How often the panel asks again: often while something moves, rarely at rest */
export const BACKUP_POLL = { busyMs: 2 * SECOND_MS, idleMs: 10 * SECOND_MS } as const;

export const isTaskActive = (t: BackupTask | null): boolean => !!t && (t.status === 'pending' || t.status === 'running');

export function pollDelayMs(s: BackupStatus | null): number {
  if (!s) return BACKUP_POLL.idleMs;
  return isTaskActive(s.task) || s.maintenance.active || s.mode === 'rebuilding' || s.health === 'pending' ? BACKUP_POLL.busyMs : BACKUP_POLL.idleMs;
}

export type BackupAction = 'enable' | 'disable' | 'reclone' | 'retry' | 'restore';

/** The buttons the state allows (the server checks them again) */
export function availableActions(s: BackupStatus): BackupAction[] {
  if (!s.configured) return [];
  const busy = isTaskActive(s.task);
  switch (s.mode) {
    case 'disabled':
      return ['enable'];
    case 'rebuilding':
      // A failed clone is retried by turning it on again
      return busy ? ['disable'] : ['enable', 'disable'];
    case 'available': {
      const out: BackupAction[] = [];
      if (s.incident) out.push('retry');
      if (!busy) out.push('reclone');
      if (s.restore.allowed) out.push('restore');
      out.push('disable');
      return out;
    }
  }
}

/** Tone of the state badge (the classes of the account states) */
export function healthTone(h: BackupHealth): 'active' | 'pending' | 'frozen' {
  if (h === 'up-to-date' || h === 'recovered') return 'active';
  if (h === 'pending' || h === 'rebuilding' || h === 'blocked') return 'pending';
  return 'frozen';
}

/** The typed name confirms the target only when it is exactly the backup database */
export const targetConfirmed = (typed: string, targetName: string | null): boolean => !!targetName && cleanTargetName(typed) === targetName;

/** The last restore failed only because some files are missing: the dialog offers to accept that */
export const missingObjectsFailure = (s: BackupStatus): boolean => s.lastRestore?.status === 'failed' && s.lastRestore.error?.code === 'restore-objects-missing';

/** The restore request for the point shown in the preview */
export function restoreRequest(p: BackupRestorePreview, allowMissingObjects: boolean): BackupRestoreRequest {
  return { point: { generation: p.point.generation, seq: p.point.seq }, acknowledgeLoss: true, ...(allowMissingObjects ? { allowMissingObjects: true } : {}) };
}
