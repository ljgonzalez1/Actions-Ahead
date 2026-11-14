import type { BackupStatus, BackupTask } from '@plan/core';
import { describe, expect, it } from 'vitest';
import { availableActions, BACKUP_POLL, cleanTargetName, healthTone, isTaskActive, missingObjectsFailure, pollDelayMs, restoreRequest, targetConfirmed } from '../src/app/backup.ts';

/** AP2_BACKUP_TOGGLE · AP2_BACKUP_RESTAURAR: what the backup panel offers from the state */

const task = (over: Partial<BackupTask> = {}): BackupTask => ({
  id: 't',
  kind: 'enable',
  status: 'done',
  requestedBy: 'boss',
  requestedAt: '2026-11-09T12:00:00.000Z',
  startedAt: null,
  finishedAt: null,
  progress: null,
  result: null,
  error: null,
  ...over,
});

const status = (over: Partial<BackupStatus> = {}): BackupStatus => ({
  configured: true,
  target: 'backup-db:5432/plan_backup',
  targetName: 'plan_backup',
  mode: 'available',
  health: 'up-to-date',
  generation: 1,
  verifiedAt: '2026-11-09T12:00:00.000Z',
  worker: { alive: true, heartbeatAt: '2026-11-09T12:00:00.000Z' },
  lastCopy: { generation: 1, seq: 4, at: '2026-11-09T12:00:00.000Z', rows: 2 },
  pending: { transactions: 0, rows: 0, oldestAt: null, newestAt: null },
  incident: null,
  lastIncident: null,
  task: null,
  lastRestore: null,
  restore: { allowed: true, reason: null },
  returnPoint: { exists: false, createdAt: null },
  maintenance: { active: false, until: null },
  settings: { debounceMs: 5000, maxWaitMs: null, alertIntervalH: 6 },
  ...over,
});

describe('backup panel decisions', () => {
  it('offers the actions each state allows', () => {
    expect(availableActions(status({ configured: false }))).toEqual([]);
    expect(availableActions(status({ mode: 'disabled' }))).toEqual(['enable']);
    expect(availableActions(status({ mode: 'rebuilding', task: task({ status: 'running' }) }))).toEqual(['disable']);
    // A failed clone: turning it on again retries it
    expect(availableActions(status({ mode: 'rebuilding', task: task({ status: 'failed' }) }))).toEqual(['enable', 'disable']);
    // The copy is rebuilt only by turning it off and on again: there is no other «clone again»
    expect(availableActions(status())).toEqual(['restore', 'disable']);
    const incident = {
      id: 'i',
      kind: 'incompatible' as const,
      code: 'constraint',
      sqlstate: '23505',
      startedAt: 'x',
      lastAttemptAt: 'x',
      attempts: 1,
      checkpointSeq: 4,
      failedSeq: 5,
      table: 'users',
      record: 'id=3',
      operation: 'I',
      column: null,
      constraint: null,
      lastSuccessAt: null,
      diagnosticId: 'd',
      confirmed: true,
      resolvedAt: null,
      resolution: null,
    };
    expect(availableActions(status({ incident }))).toEqual(['retry', 'restore', 'disable']);
    expect(availableActions(status({ restore: { allowed: false, reason: 'busy' }, task: task({ kind: 'restore', status: 'pending' }) }))).toEqual(['disable']);
  });

  it('asks again often while something moves and rarely at rest', () => {
    expect(pollDelayMs(null)).toBe(BACKUP_POLL.idleMs);
    expect(pollDelayMs(status())).toBe(BACKUP_POLL.idleMs);
    expect(pollDelayMs(status({ health: 'pending' }))).toBe(BACKUP_POLL.busyMs);
    expect(pollDelayMs(status({ mode: 'rebuilding' }))).toBe(BACKUP_POLL.busyMs);
    expect(pollDelayMs(status({ maintenance: { active: true, until: 'x' } }))).toBe(BACKUP_POLL.busyMs);
    expect(pollDelayMs(status({ task: task({ status: 'running' }) }))).toBe(BACKUP_POLL.busyMs);
    expect(isTaskActive(task({ status: 'pending' }))).toBe(true);
    expect(isTaskActive(task({ status: 'cancelled' }))).toBe(false);
    expect(isTaskActive(null)).toBe(false);
  });

  it('confirms the target only with the exact name, cleaned like any typed text', () => {
    expect(targetConfirmed('plan_backup', 'plan_backup')).toBe(true);
    expect(targetConfirmed('  plan_backup​ ', 'plan_backup')).toBe(true);
    expect(targetConfirmed('Plan_backup', 'plan_backup')).toBe(false);
    expect(targetConfirmed('plan_backup', null)).toBe(false);
    expect(targetConfirmed('', 'plan_backup')).toBe(false);
    expect(cleanTargetName('a\nb')).toBe('a b');
    expect(cleanTargetName('x'.repeat(80)).length).toBe(63);
  });

  it('builds the restore request for the point of the preview, accepting missing files only when offered', () => {
    const preview = { point: { generation: 2, seq: 9, at: 'x' }, lost: { transactions: 3, rows: 4, since: 'x', newestAt: 'y' }, allowed: true, reason: null };
    expect(restoreRequest(preview, false)).toEqual({ point: { generation: 2, seq: 9 }, acknowledgeLoss: true });
    expect(restoreRequest(preview, true)).toEqual({ point: { generation: 2, seq: 9 }, acknowledgeLoss: true, allowMissingObjects: true });
    const failed = task({
      kind: 'restore',
      status: 'failed',
      error: { kind: 'failed', code: 'restore-objects-missing', sqlstate: null, table: null, column: null, constraint: null, operation: null, record: null, failedSeq: null, detail: null, diagnosticId: 'd' },
    });
    expect(missingObjectsFailure(status({ lastRestore: failed }))).toBe(true);
    expect(missingObjectsFailure(status({ lastRestore: task({ kind: 'restore', status: 'done' }) }))).toBe(false);
  });

  it('gives each state a tone', () => {
    expect(healthTone('up-to-date')).toBe('active');
    expect(healthTone('recovered')).toBe('active');
    expect(healthTone('blocked')).toBe('pending');
    expect(healthTone('rebuilding')).toBe('pending');
    expect(healthTone('disabled')).toBe('frozen');
    expect(healthTone('unavailable')).toBe('frozen');
  });
});
