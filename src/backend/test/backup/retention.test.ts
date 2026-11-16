import { BACKUP, HOUR_MS } from '@plan/config';
import type { AttachmentUploadResponse, EditResponse, PlanResponse } from '@plan/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackupRetentionError } from '../../src/backup/retention.ts';
import { readState } from '../../src/backup/state.ts';
import { BackupWorker } from '../../src/backup/worker.ts';
import type { Db } from '../../src/db/connection.ts';
import { ADMIN, ANA, quiet, startApp, uid, type Client, type TestApp } from '../helpers.ts';
import { BACKUP_DB_NAME, pgliteDb } from './harness.ts';

// An app and two embedded databases per test: generous limits when the machine is busy
vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

/**
 * REQ_S3_TRIM · the files a clone of the backup still needs are never deleted while it runs: the
 * clone reads a snapshot of the main database and copies it table by table, so a file deleted after
 * that snapshot may be named by rows not copied yet. Retention fails closed from the moment the clone
 * is asked for until it ends; then the copy itself names what it needs, a restore finds every file,
 * and a file nothing references any more can be deleted.
 */

const BACKUP_ENV = { BACKUP_DB_HOST: 'backup-db', BACKUP_DB_NAME };
const LINE = uid('linebackupfiles');
const STEP = uid('stepbackupfiles');

let t: TestApp;
let backupDb: Db;
afterEach(async () => {
  await t?.close();
  await backupDb?.close();
});

async function setUp(): Promise<{ ana: Client; worker: BackupWorker; clock: { ms: number }; pause: { armed: boolean; reached: boolean; release: () => void; wait: () => Promise<void> } }> {
  backupDb = pgliteDb();
  t = await startApp(BACKUP_ENV, undefined, { backupDb });
  const ana = await t.login(ANA);
  const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
  await ana.ok<EditResponse>(ana.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'line.create', uid: LINE, line: { name: 'Papers' } }, { op: 'step.create', uid: STEP, line: LINE, step: { title: 'Contract' } }] }));
  const clock = { ms: Date.now() };
  let release: () => void = () => undefined;
  const pause = {
    armed: false,
    reached: false,
    release: () => release(),
    wait: async () => {
      if (!pause.armed) return;
      pause.reached = true;
      await new Promise<void>((r) => (release = r));
    },
  };
  const worker = new BackupWorker({
    main: t.db,
    backup: backupDb,
    cfg: { debounceMs: BACKUP.debounceMsMin, maxWaitMs: null, alertIntervalMs: 6 * HOUR_MS },
    log: quiet,
    sender: null,
    store: t.store,
    clock: () => clock.ms,
    workerId: 'w1',
    heartbeatFile: null,
    hooks: { clone: { onProgress: async (x) => (x.phase === 'verify' ? pause.wait() : undefined) } },
    renewEveryMs: 20,
  });
  return { ana, worker, clock, pause };
}

const upload = (c: Client, text: string) => c.ok<AttachmentUploadResponse>(c.send('POST', `/api/steps/${STEP}/attachments`, Buffer.from(text), { 'content-type': 'text/plain', 'x-file-name': encodeURIComponent('contract.txt') }));
const keyOf = async (attachment: string) => (await t.db.kysely.selectFrom('attachments').select('object_key').where('uid', '=', attachment).executeTakeFirstOrThrow()).object_key;

describe('REQ_S3_TRIM · a clone of the backup keeps the files it needs', () => {
  it('a file deleted while the backup is being cloned survives; the restore finds it; once nothing needs it, it can be deleted', async () => {
    const { ana, worker, clock, pause } = await setUp();
    const admin = await t.login(ADMIN);
    const file = await upload(ana, 'the signed contract');
    const key = await keyOf(file.attachment.uid);
    // The backup is turned on: from the request on, retention refuses (the clone has not started yet)
    await admin.ok(admin.post('/api/admin/backup/enable', { confirmTarget: BACKUP_DB_NAME }));
    await expect(t.deps.pgBackup.retention.listObjectKeysNeededByBackup()).rejects.toMatchObject({ reason: 'busy' });
    // The clone runs; it stops after its snapshot was copied (the deletion below comes after that snapshot)
    pause.armed = true;
    const cloning = worker.tick();
    await vi.waitFor(() => expect(pause.reached).toBe(true));
    await expect(t.deps.pgBackup.retention.listObjectKeysNeededByBackup()).rejects.toBeInstanceOf(BackupRetentionError);
    // Ana deletes the file through the normal service: the row goes, the object stays (the clone may need it)
    await ana.ok(ana.del(`/api/attachments/${file.attachment.uid}`));
    expect(t.store.objects.has(key)).toBe(true);
    pause.release();
    expect(await cloning).toEqual({ action: 'task', kind: 'enable', status: 'done' });
    // The copy names the file (its snapshot had it): a purge keeps it
    expect(await t.deps.pgBackup.retention.listObjectKeysNeededByBackup()).toContain(key);
    await t.deps.storage.processDeletions({ includeFailed: true });
    expect(t.store.objects.has(key)).toBe(true);
    // Restoring the copy brings the row back, and its file is there (the restore checks every file)
    const st = await admin.ok<{ generation: number; lastCopy: { seq: number } }>(admin.get('/api/admin/backup'));
    await admin.ok(admin.post('/api/admin/backup/restore', { point: { generation: st.generation, seq: st.lastCopy.seq }, acknowledgeLoss: true }));
    clock.ms += BACKUP.pollMs;
    expect(await worker.tick()).toEqual({ action: 'task', kind: 'restore', status: 'done' });
    const after = await t.login(ANA);
    const back = await after.get(`/api/attachments/${file.attachment.uid}`);
    expect(back.statusCode).toBe(200);
    expect(back.body).toBe('the signed contract');
    expect((await readState(t.db.kysely)).mode).toBe('available');
  });

  it('when no live or restorable copy names a file any more, it is deleted', async () => {
    const { ana, worker } = await setUp();
    const admin = await t.login(ADMIN);
    await admin.ok(admin.post('/api/admin/backup/enable', { confirmTarget: BACKUP_DB_NAME }));
    expect(await worker.tick()).toEqual({ action: 'task', kind: 'enable', status: 'done' });
    const file = await upload(ana, 'a draft nobody keeps');
    const key = await keyOf(file.attachment.uid);
    // Not copied yet: only the main database names it; deleting it deletes the object
    await ana.ok(ana.del(`/api/attachments/${file.attachment.uid}`));
    expect(t.store.objects.has(key)).toBe(false);
  });
});
