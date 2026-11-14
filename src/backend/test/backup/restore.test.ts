import { BACKUP } from '@plan/config';
import { sql } from 'kysely';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { captureInstalled } from '../../src/backup/capture.ts';
import { readCheckpoint } from '../../src/backup/checkpoint.ts';
import { BackupRetention, BackupRetentionError } from '../../src/backup/retention.ts';
import { checksumTable, REPLICATED_TABLES, schemaExists } from '../../src/backup/tables.ts';
import { readSyncEpoch } from '../../src/services/epoch.ts';
import { connect } from '../../src/db/connection.ts';
import { ADMIN_ACTOR, createHarness, noteUid, type Harness } from './harness.ts';

// Two embedded databases per test: generous limits when the machine is busy
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/** AP2_BACKUP_RESTAURAR: restore the main database from the verified backup, all or nothing */

let h: Harness;
afterEach(async () => {
  await h?.close();
});

async function mainSums(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of REPLICATED_TABLES) {
    const s = await checksumTable(h.main.kysely, 'public', t.name);
    out[t.name] = `${s.rows}:${s.sum}`;
  }
  return out;
}

const attachment = (uid: string, key: string) => ({
  uid,
  user_id: 2,
  owner_kind: 'step',
  owner_uid: 'S'.repeat(64),
  kind: 'document',
  mime: 'text/plain',
  ext: 'txt',
  display_name: 'notas.txt',
  stored_name: 'notas.txt',
  size: 3,
  stored_size: 3,
  compression: 'none',
  sha256: 'a'.repeat(64),
  position: 0,
  object_key: key,
  created_at: '2026-11-09T12:00:00.000Z',
});

/** A backup with two notes and a file, then one more change that only the main database has */
async function prepare(): Promise<{ point: { generation: number; seq: number } }> {
  await h.enable();
  await h.addNote(noteUid(1), 'uno');
  await h.addNote(noteUid(2), 'dos');
  await h.store.put('users/BBBB/file1', Buffer.from('abc'), 'text/plain');
  // v0.8.3 (AP2_UID_DB): a file belongs to an element of the plan (foreign key by uid)
  await h.main.kysely.insertInto('plan_elements').values({ user_id: 2, uid: 'S'.repeat(64), kind: 'step', element_key: 'S1', parent_uid: null }).onConflict((oc) => oc.doNothing()).execute();
  await h.main.kysely
    .insertInto('attachments')
    .values(attachment('F'.repeat(64), 'users/BBBB/file1'))
    .execute();
  await h.flush();
  await h.addNote(noteUid(3), 'tres, after the point');
  const st = await h.service.status();
  return { point: { generation: st.generation, seq: st.lastCopy.seq } };
}

describe('AP2_BACKUP_RESTAURAR · preview and confirmation', () => {
  it('shows the point and the changes that would be lost, and needs an explicit confirmation of that point', async () => {
    h = await createHarness();
    const { point } = await prepare();
    const preview = await h.service.restorePreview();
    expect(preview.point).toMatchObject(point);
    expect(preview.point.at).not.toBeNull();
    expect(preview.lost.transactions).toBe(1);
    expect(preview.allowed).toBe(true);
    await expect(h.service.restore(ADMIN_ACTOR, { point }, null)).rejects.toMatchObject({ code: 'backup-confirm' });
    await expect(h.service.restore(ADMIN_ACTOR, { point: { generation: point.generation, seq: point.seq - 1 }, acknowledgeLoss: true }, null)).rejects.toMatchObject({ code: 'backup-conflict', extra: { params: { reason: 'point-changed' } } });
    await expect(h.service.restore(ADMIN_ACTOR, { point: { generation: 'x', seq: 1 }, acknowledgeLoss: true }, null)).rejects.toMatchObject({ code: 'invalid-body' });
    const r = await h.service.restore(ADMIN_ACTOR, { point, acknowledgeLoss: true }, null);
    expect(r.task).toMatchObject({ kind: 'restore', status: 'pending' });
    // A second request while one is waiting is refused
    await expect(h.service.restore(ADMIN_ACTOR, { point, acknowledgeLoss: true }, null)).rejects.toMatchObject({ code: 'backup-conflict', extra: { params: { reason: 'busy' } } });
  });
});

describe('AP2_BACKUP_RESTAURAR · restore', () => {
  it('replaces the main database with the backup, keeps a return point, rotates the epoch and resumes the copy', async () => {
    h = await createHarness();
    const { point } = await prepare();
    const epochBefore = await readSyncEpoch(h.main.kysely);
    await h.service.restore(ADMIN_ACTOR, { point, acknowledgeLoss: true }, null);
    // Everything committed after the point is discarded (the change, the epoch read, the audit of the request)
    const lost = (await h.service.restorePreview()).lost.transactions;
    expect(lost).toBeGreaterThanOrEqual(1);
    expect(await h.tick()).toMatchObject({ action: 'task', kind: 'restore', status: 'done' });
    expect((await h.mainRows<{ uid: string }>('notes', 'uid')).map((r) => r.uid)).toEqual([noteUid(1), noteUid(2)]);
    expect(await readSyncEpoch(h.main.kysely)).not.toBe(epochBefore);
    // The return point has the main database as it was (with the lost change)
    expect(await schemaExists(h.main.kysely, BACKUP.schemas.returnPoint)).toBe(true);
    const back = await sql<{ uid: string }>`select uid from ${sql.id(BACKUP.schemas.returnPoint, 'notes')} order by uid`.execute(h.main.kysely);
    expect(back.rows.map((r) => r.uid)).toEqual([noteUid(1), noteUid(2), noteUid(3)]);
    expect(await schemaExists(h.main.kysely, BACKUP.schemas.candidate)).toBe(false);
    // The sequences go on above the restored ids
    await h.main.kysely.insertInto('audit_log').values({ at: h.clock.iso(), user_id: null, username: 'x', action: 'test', detail: 'x', ip: null }).execute();
    // The capture is on the restored tables; the barrier is down
    expect(await captureInstalled(h.main.kysely)).toBe(true);
    const st = await h.service.status();
    expect(st.maintenance.active).toBe(false);
    expect(st.lastRestore).toMatchObject({ status: 'done', result: { discardedTransactions: lost, epochRotated: true, objectsChecked: true, missingObjects: 0 } });
    expect(st.returnPoint.exists).toBe(true);
    // The audit and the new epoch are copied next: both databases end up equal
    expect(await h.flush()).toMatchObject({ action: 'applied' });
    expect(await h.sameData()).toEqual([]);
    const audit = await h.mainRows<{ action: string }>('audit_log', 'id');
    expect(audit.some((a) => a.action === 'backup-restore')).toBe(true);
    // Discarding the return point frees it
    await h.service.discardReturnPoint(ADMIN_ACTOR, null);
    expect(await schemaExists(h.main.kysely, BACKUP.schemas.returnPoint)).toBe(false);
  });

  it('a failure while switching leaves the main database exactly as it was (no half-replaced database)', async () => {
    let fail: string | null = 'verify-switch';
    h = await createHarness({
      hooks: {
        restore: {
          stage: (s) => {
            if (s === fail) throw new Error(`simulated failure at ${s}`);
          },
        },
      },
    });
    const { point } = await prepare();
    const epoch = await readSyncEpoch(h.main.kysely);
    await h.service.restore(ADMIN_ACTOR, { point, acknowledgeLoss: true }, null);
    const before = await mainSums();
    const journal = await h.main.kysely.selectFrom('backup_journal').select('id').execute();
    expect(await h.tick()).toMatchObject({ action: 'task', kind: 'restore', status: 'failed' });
    expect(await mainSums()).toEqual(before);
    expect(await readSyncEpoch(h.main.kysely)).toBe(epoch);
    expect(await h.main.kysely.selectFrom('backup_journal').select('id').execute()).toEqual(journal);
    expect(await schemaExists(h.main.kysely, BACKUP.schemas.candidate)).toBe(false);
    expect(await schemaExists(h.main.kysely, BACKUP.schemas.returnPoint)).toBe(false);
    expect(await captureInstalled(h.main.kysely)).toBe(true);
    const st = await h.service.status();
    expect(st.maintenance.active).toBe(false);
    expect(st.lastRestore).toMatchObject({ status: 'failed' });
    expect(st.lastRestore?.error?.diagnosticId).toMatch(/^[0-9a-f]{12}$/);
    // Writes go on and the copy resumes with the change made after the point
    await h.addNote(noteUid(4), 'after the failed restore');
    expect(await h.flush()).toMatchObject({ action: 'applied' });
    expect(await h.sameData()).toEqual([]);
    // A later restore at the new point succeeds
    fail = null;
    const now = await h.service.status();
    await h.service.restore(ADMIN_ACTOR, { point: { generation: now.generation, seq: now.lastCopy.seq }, acknowledgeLoss: true }, null);
    expect(await h.tick()).toMatchObject({ action: 'task', status: 'done' });
  });

  it('a failure before the switch (reading the backup) leaves everything as it was too', async () => {
    h = await createHarness({
      hooks: {
        restore: {
          stage: (s) => {
            if (s === 'validate') throw new Error('simulated failure while validating');
          },
        },
      },
    });
    const { point } = await prepare();
    await h.service.restore(ADMIN_ACTOR, { point, acknowledgeLoss: true }, null);
    const before = await mainSums();
    expect(await h.tick()).toMatchObject({ status: 'failed' });
    expect(await mainSums()).toEqual(before);
    expect(await schemaExists(h.main.kysely, BACKUP.schemas.candidate)).toBe(false);
  });

  it('refuses a backup that references files no longer in the storage unless the administrator accepts it', async () => {
    h = await createHarness();
    const { point } = await prepare();
    await h.store.delete(['users/BBBB/file1']);
    await h.service.restore(ADMIN_ACTOR, { point, acknowledgeLoss: true }, null);
    expect(await h.tick()).toMatchObject({ status: 'failed' });
    expect((await h.service.status()).lastRestore?.error).toMatchObject({ code: 'restore-objects-missing' });
    expect((await h.mainRows('notes')).length).toBe(3);
    await h.service.restore(ADMIN_ACTOR, { point, acknowledgeLoss: true, allowMissingObjects: true }, null);
    expect(await h.tick()).toMatchObject({ status: 'done' });
    expect((await h.service.status()).lastRestore?.result).toMatchObject({ missingObjects: 1 });
  });

  it('refuses when the backup moved on after the confirmation (the point is checked against the backup itself)', async () => {
    h = await createHarness();
    const { point } = await prepare();
    await h.service.restore(ADMIN_ACTOR, { point, acknowledgeLoss: true }, null);
    // The real checkpoint differs from the mirror the panel showed (another worker applied a batch)
    await sql`update backup_checkpoint set commit_seq = commit_seq + 1`.execute(h.backup.kysely);
    expect(await h.tick()).toMatchObject({ status: 'failed' });
    expect((await h.service.status()).lastRestore?.error).toMatchObject({ code: 'restore-point-changed' });
    expect((await h.mainRows('notes')).length).toBe(3);
  });

  it('a restore left running by a worker that died is closed as interrupted and the barrier comes down', async () => {
    h = await createHarness();
    const { point } = await prepare();
    const r = await h.service.restore(ADMIN_ACTOR, { point, acknowledgeLoss: true }, null);
    await h.main.kysely
      .updateTable('backup_tasks')
      .set({ status: 'running', started_at: h.clock.iso() })
      .where('id', '=', r.task?.id ?? '')
      .execute();
    await h.main.kysely
      .insertInto('maintenance_barrier')
      .values({ id: 'restore', active: true, reason: 'restore', task_id: r.task?.id ?? null, started_at: h.clock.iso(), expires_at: '2999-01-01T00:00:00.000Z', retry_after_s: 30 })
      .execute();
    const w2 = h.newWorker('w2');
    h.clock.advance(BACKUP.leaseMs + 1);
    expect(await h.tick(w2)).toMatchObject({ action: 'task', kind: 'restore', status: 'failed' });
    const st = await h.service.status();
    expect(st.lastRestore?.error).toMatchObject({ code: 'interrupted' });
    expect(st.maintenance.active).toBe(false);
    expect((await h.mainRows('notes')).length).toBe(3);
  });
});

describe('AP2_S3_RECORTAR · retention of the objects the backup needs', () => {
  it('lists the keys of the enabled backup and of the return point; nothing while disabled; fails closed during a restore', async () => {
    h = await createHarness();
    const retention = new BackupRetention(h.main, () => h.backup);
    expect(await retention.listObjectKeysNeededByBackup()).toEqual(new Set());
    const { point } = await prepare();
    // Deleted in the main database but still in the backup: kept
    await h.main.kysely.deleteFrom('attachments').execute();
    expect(await retention.listObjectKeysNeededByBackup()).toEqual(new Set(['users/BBBB/file1']));
    await h.service.restore(ADMIN_ACTOR, { point, acknowledgeLoss: true }, null);
    await expect(retention.listObjectKeysNeededByBackup()).rejects.toBeInstanceOf(BackupRetentionError);
    await h.tick();
    // After the restore: in the return point (and in the restored main database)
    expect(await retention.listObjectKeysNeededByBackup()).toEqual(new Set(['users/BBBB/file1']));
    await h.service.discardReturnPoint(ADMIN_ACTOR, null);
    await h.service.disable(ADMIN_ACTOR, null);
    expect(await retention.listObjectKeysNeededByBackup()).toEqual(new Set());
    // Unreachable backup database: the purge must not delete anything
    await h.service.enable(ADMIN_ACTOR, { confirmTarget: 'plan_backup' }, null);
    await h.tick();
    // A backup database nobody answers on (port 1 of this machine)
    const down = connect({ client: 'postgres', url: null, host: '127.0.0.1', port: 1, database: 'x', user: 'x', password: 'x', ssl: 'off', sslCa: null, poolMax: 1 });
    const broken = new BackupRetention(h.main, () => down);
    await expect(broken.listObjectKeysNeededByBackup()).rejects.toMatchObject({ reason: 'unreachable' });
    await down.close();
    expect((await readCheckpoint(h.backup.kysely))?.verified).toBe(true);
  });
});
