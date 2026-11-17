import { BACKUP } from '@plan/config';
import { sql } from 'kysely';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { captureInstalled } from '../../src/backup/capture.ts';
import { readCheckpoint } from '../../src/backup/checkpoint.ts';
import { readState } from '../../src/backup/state.ts';
import { schemaExists } from '../../src/backup/tables.ts';
import { ADMIN_ACTOR, BACKUP_DB_NAME, createHarness, noteUid, type Harness } from './harness.ts';

// Two embedded databases per test: generous limits when the machine is busy
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/**
 * REQ_BACKUP_TOGGLE: turning the backup off and on. While it is on only the committed transactions are
 * copied; the copy is rebuilt from scratch only when it is turned off and on again (there is no other
 * way to clone it again).
 */

let h: Harness;
afterEach(async () => {
  await h?.close();
});

const confirm = { confirmTarget: BACKUP_DB_NAME };

describe('REQ_BACKUP_TOGGLE · states disabled, rebuilding, available', () => {
  it('starts disabled; turning it on twice makes one clone; restore only after the clone is verified', async () => {
    h = await createHarness();
    expect((await h.service.status()).mode).toBe('disabled');
    expect((await h.service.status()).restore).toEqual({ allowed: false, reason: 'disabled' });
    await h.addNote(noteUid(1), 'before the backup existed');
    const a = await h.service.enable(ADMIN_ACTOR, confirm, null);
    const b = await h.service.enable(ADMIN_ACTOR, confirm, null);
    expect(a.task?.id).toBeTruthy();
    expect(b.task?.id).toBe(a.task?.id);
    expect(b.status.mode).toBe('rebuilding');
    expect(b.status.restore.reason).toBe('rebuilding');
    expect(await h.main.kysely.selectFrom('backup_tasks').select('id').execute()).toHaveLength(1);
    expect(await h.tick()).toMatchObject({ action: 'task', kind: 'enable', status: 'done' });
    const st = await h.service.status();
    expect(st.mode).toBe('available');
    expect(st.generation).toBe(1);
    expect(st.verifiedAt).not.toBeNull();
    expect(st.restore.allowed).toBe(true);
    expect(st.task).toMatchObject({ kind: 'enable', status: 'done' });
    expect(await h.sameData()).toEqual([]);
    // Once available, turning it on again changes nothing
    const c = await h.service.enable(ADMIN_ACTOR, confirm, null);
    expect(c.task).toBeNull();
    expect(await h.main.kysely.selectFrom('backup_tasks').select('id').execute()).toHaveLength(1);
  });

  it('asks for the name of the backup database before deleting or recreating its tables', async () => {
    h = await createHarness();
    await expect(h.service.enable(ADMIN_ACTOR, { confirmTarget: 'plan' }, null)).rejects.toMatchObject({ code: 'backup-confirm' });
    await expect(h.service.enable(ADMIN_ACTOR, {}, null)).rejects.toMatchObject({ code: 'backup-confirm' });
    await h.enable();
    await h.service.disable(ADMIN_ACTOR, null);
    await expect(h.service.enable(ADMIN_ACTOR, { confirmTarget: ` ${BACKUP_DB_NAME}x` }, null)).rejects.toMatchObject({ code: 'backup-confirm' });
    expect((await h.service.status()).mode).toBe('disabled');
  });

  it('turning it off in the middle of a batch stops at a consistent point (the batch is rolled back)', async () => {
    let disableDuringBatch = false;
    h = await createHarness({
      hooks: {
        apply: {
          afterStatement: async () => {
            if (!disableDuringBatch) return;
            disableDuringBatch = false;
            await h.service.disable(ADMIN_ACTOR, null);
          },
        },
      },
    });
    await h.enable();
    await h.addNote(noteUid(1), 'a');
    await h.flush();
    const cp = await readCheckpoint(h.backup.kysely);
    await h.addNote(noteUid(2), 'b');
    await h.addNote(noteUid(3), 'c');
    disableDuringBatch = true;
    await h.tick();
    h.clock.advance(5000);
    expect((await h.tick()).action).toBe('aborted');
    expect(await readCheckpoint(h.backup.kysely)).toEqual(cp);
    expect((await h.liveRows<{ uid: string }>('notes')).map((r) => r.uid)).toEqual([noteUid(1)]);
    // The next pass applies «disabled»: no capture, no journal, nothing copied, restore refused
    expect((await h.tick()).action).toBe('disabled');
    expect(await captureInstalled(h.main.kysely)).toBe(false);
    expect(await h.main.kysely.selectFrom('backup_journal').select('id').execute()).toEqual([]);
    await h.addNote(noteUid(4), 'd');
    expect(await h.main.kysely.selectFrom('backup_journal').select('id').execute()).toEqual([]);
    const st = await h.service.status();
    expect(st).toMatchObject({ mode: 'disabled', health: 'disabled', restore: { allowed: false, reason: 'disabled' } });
    await expect(h.service.restore(ADMIN_ACTOR, { point: { generation: st.generation, seq: st.lastCopy.seq }, acknowledgeLoss: true }, null)).rejects.toMatchObject({ code: 'backup-conflict', extra: { params: { reason: 'disabled' } } });
    await expect(h.service.retry(ADMIN_ACTOR, null)).rejects.toMatchObject({ code: 'backup-conflict' });
    await h.service.disable(ADMIN_ACTOR, null); // idempotent
  });

  it('turning it on again drops and recreates the backup tables with a full clone (new generation)', async () => {
    h = await createHarness();
    await h.enable();
    await h.service.disable(ADMIN_ACTOR, null);
    await h.tick();
    await sql`insert into ${sql.id(BACKUP.schemas.live, 'notes')} (uid, user_id, body, position, created_at, updated_at) values (${noteUid(7)}, 2, 'stale', 0, 'x', 'x')`.execute(h.backup.kysely);
    await h.addNote(noteUid(1), 'made while it was off');
    await h.service.enable(ADMIN_ACTOR, confirm, null);
    expect(await h.tick()).toMatchObject({ action: 'task', status: 'done' });
    expect((await readCheckpoint(h.backup.kysely))?.generation).toBe(2);
    expect((await h.liveRows<{ uid: string }>('notes')).map((r) => r.uid)).toEqual([noteUid(1)]);
    expect(await h.sameData()).toEqual([]);
  });

  it('a failed rebuild only touches the backup, keeps restore blocked and can be retried', async () => {
    let failCopy = true;
    h = await createHarness({
      hooks: {
        clone: {
          afterChunk: (table) => {
            if (failCopy && table === 'users') throw Object.assign(new Error('disk full'), { code: '53100' });
          },
        },
      },
    });
    await h.addNote(noteUid(1), 'a');
    const mainBefore = await h.mainRows('notes');
    await h.service.enable(ADMIN_ACTOR, confirm, null);
    expect(await h.tick()).toMatchObject({ action: 'task', status: 'failed' });
    const st = await h.service.status();
    expect(st).toMatchObject({ mode: 'rebuilding', restore: { allowed: false, reason: 'rebuilding' }, task: { kind: 'enable', status: 'failed' } });
    expect(st.task?.error?.diagnosticId).toMatch(/^[0-9a-f]{12}$/);
    expect(await schemaExists(h.backup.kysely, BACKUP.schemas.live)).toBe(false);
    expect(await h.mainRows('notes')).toEqual(mainBefore);
    // The worker does not retry by itself; turning it on again does
    expect((await h.tick()).action).toBe('idle');
    failCopy = false;
    const again = await h.service.enable(ADMIN_ACTOR, confirm, null);
    expect(again.task?.id).not.toBe(st.task?.id);
    expect(await h.tick()).toMatchObject({ action: 'task', status: 'done' });
    expect((await h.service.status()).mode).toBe('available');
    expect(await h.sameData()).toEqual([]);
  });
});

describe('REQ_BACKUP_TOGGLE · rebuilding the copy (only by turning it off and on again)', () => {
  it('copies a consistent snapshot, then replays the writes made during the clone: none is lost', async () => {
    let writeDuringClone = false;
    h = await createHarness({
      hooks: {
        clone: {
          onProgress: async (p) => {
            // After the snapshot was read and before the new copy is swapped in
            if (writeDuringClone && p.phase === 'verify') {
              writeDuringClone = false;
              await h.addNote(noteUid(50), 'written while cloning');
              await h.setNote(noteUid(1), 'changed while cloning');
            }
          },
        },
      },
    });
    await h.enable();
    for (let i = 1; i <= 3; i++) await h.addNote(noteUid(i), `n${i}`);
    await h.flush();
    // The backup was damaged by hand: turning it off and on again rebuilds it
    await sql`delete from ${sql.id(BACKUP.schemas.live, 'notes')}`.execute(h.backup.kysely);
    await h.service.disable(ADMIN_ACTOR, null);
    expect((await h.tick()).action).toBe('disabled');
    writeDuringClone = true;
    const r = await h.service.enable(ADMIN_ACTOR, confirm, null);
    expect(r.status.mode).toBe('rebuilding');
    expect(await h.tick()).toMatchObject({ action: 'task', kind: 'enable', status: 'done' });
    const position = (await readCheckpoint(h.backup.kysely))?.commitSeq ?? 0;
    expect((await h.liveRows<{ uid: string }>('notes', 'uid')).map((x) => x.uid)).toEqual([noteUid(1), noteUid(2), noteUid(3)]);
    // The writes made during the clone come after its capture position and are copied next
    expect(await h.flush()).toMatchObject({ action: 'applied' });
    expect((await readCheckpoint(h.backup.kysely))?.commitSeq).toBeGreaterThan(position);
    expect(await h.sameData()).toEqual([]);
    expect((await readState(h.main.kysely)).generation).toBe(2);
  });

  it('while it is on only the committed transactions are copied: pressing «turn on» again does not clone it again', async () => {
    h = await createHarness();
    await h.enable();
    await h.addNote(noteUid(1), 'a');
    await h.flush();
    const generation = (await readState(h.main.kysely)).generation;
    // Pressing «turn on» again while it is on changes nothing (no new clone)
    expect((await h.service.enable(ADMIN_ACTOR, confirm, null)).task).toBeNull();
    await h.addNote(noteUid(2), 'b');
    expect(await h.flush()).toMatchObject({ action: 'applied' });
    expect((await readState(h.main.kysely)).generation).toBe(generation);
    expect(await h.main.kysely.selectFrom('backup_tasks').select('id').execute()).toHaveLength(1);
  });

  it('a clone interrupted before the new generation is swapped in leaves the previous copy intact', async () => {
    let fail = false;
    h = await createHarness({
      hooks: {
        clone: {
          onProgress: async (p) => {
            if (fail && p.phase === 'swap') throw new Error('killed before the swap');
          },
        },
      },
    });
    await h.enable();
    await h.addNote(noteUid(1), 'a');
    await h.flush();
    const before = await readCheckpoint(h.backup.kysely);
    fail = true;
    await h.service.disable(ADMIN_ACTOR, null);
    await h.tick();
    await h.service.enable(ADMIN_ACTOR, confirm, null);
    expect(await h.tick()).toMatchObject({ action: 'task', status: 'failed' });
    expect(await readCheckpoint(h.backup.kysely)).toEqual(before);
    expect((await h.liveRows<{ uid: string }>('notes')).map((x) => x.uid)).toEqual([noteUid(1)]);
    fail = false;
    await h.service.enable(ADMIN_ACTOR, confirm, null);
    expect(await h.tick()).toMatchObject({ action: 'task', status: 'done' });
    expect(await schemaExists(h.backup.kysely, BACKUP.schemas.staging)).toBe(false);
    expect(await h.sameData()).toEqual([]);
  });
});
