import { BACKUP } from '@plan/config';
import { sql } from 'kysely';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyBatch, buildRuns, planBatch } from '../../src/backup/apply.ts';
import { captureInstalled, captureStatus, installCapture, readHead, removeCapture } from '../../src/backup/capture.ts';
import { readCheckpoint } from '../../src/backup/checkpoint.ts';
import { readState } from '../../src/backup/state.ts';
import { createHarness, noteUid, type Harness } from './harness.ts';

// Two embedded databases per test: generous limits when the machine is busy
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/** AP2_BACKUP_SYNC: committed changes, in commit order, applied after the idle interval, resumable */

let h: Harness;
afterEach(async () => {
  await h?.close();
});

describe('AP2_BACKUP_SYNC · capture of committed changes', () => {
  it('installs the capture idempotently on every replicated table and removes it', async () => {
    h = await createHarness();
    expect(await captureInstalled(h.main.kysely)).toBe(false);
    await installCapture(h.main.kysely);
    await installCapture(h.main.kysely);
    const s = await captureStatus(h.main.kysely);
    expect(s.commit).toBe(true);
    expect(s.tables).toBe(s.expected);
    expect(s.expected).toBeGreaterThan(15);
    await h.addNote(noteUid(1), 'uno');
    expect(await readHead(h.main.kysely)).toBe(1);
    await removeCapture(h.main.kysely);
    expect(await captureInstalled(h.main.kysely)).toBe(false);
    const j = await h.main.kysely.selectFrom('backup_journal').select('id').execute();
    expect(j).toEqual([]);
  });

  it('journals nothing of a rolled-back transaction nor of a rolled-back savepoint', async () => {
    h = await createHarness();
    await h.enable();
    await h.addNote(noteUid(1), 'kept');
    await expect(
      h.main.kysely.transaction().execute(async (trx) => {
        await trx
          .insertInto('notes')
          .values({ uid: noteUid(2), user_id: 2, body: 'rolled back', position: 0, created_at: h.clock.iso(), updated_at: h.clock.iso() })
          .execute();
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    await h.main.kysely.transaction().execute(async (trx) => {
      await trx
        .insertInto('notes')
        .values({ uid: noteUid(3), user_id: 2, body: 'outer', position: 0, created_at: h.clock.iso(), updated_at: h.clock.iso() })
        .execute();
      await sql`savepoint s1`.execute(trx);
      await trx
        .insertInto('notes')
        .values({ uid: noteUid(4), user_id: 2, body: 'inner, rolled back', position: 0, created_at: h.clock.iso(), updated_at: h.clock.iso() })
        .execute();
      await sql`rollback to savepoint s1`.execute(trx);
    });
    const journal = await h.main.kysely.selectFrom('backup_journal').select(['tbl', 'new_key']).orderBy('id').execute();
    expect(journal.map((r) => JSON.parse(r.new_key ?? '{}').uid)).toEqual([noteUid(1), noteUid(3)]);
    // Two committed transactions, two sequences
    const txns = await h.main.kysely.selectFrom('backup_txn').select('commit_seq').orderBy('commit_seq').execute();
    expect(txns.map((t) => t.commit_seq)).toEqual([1, 2]);
    expect((await h.flush()).action).toBe('applied');
    expect((await h.liveRows<{ uid: string }>('notes', 'uid')).map((r) => r.uid)).toEqual([noteUid(1), noteUid(3)]);
    expect(await h.sameData()).toEqual([]);
  });

  it('applies updates, deletes, key changes and an emptied table in commit order (whole-row images)', async () => {
    h = await createHarness();
    await h.enable();
    await h.addNote(noteUid(1), 'a');
    await h.addNote(noteUid(2), 'b');
    await h.setNote(noteUid(1), 'a2');
    await h.main.kysely
      .updateTable('notes')
      .set({ uid: noteUid(9) })
      .where('uid', '=', noteUid(2))
      .execute();
    await h.main.kysely.deleteFrom('notes').where('uid', '=', noteUid(1)).execute();
    await h.main.kysely.insertInto('app_settings').values({ key: 'k1', value: 'v1', updated_at: h.clock.iso() }).execute();
    await sql`truncate table ip_stats`.execute(h.main.kysely);
    await h.main.kysely.insertInto('ip_stats').values({ ip: '10.0.0.1', requests: 3, first_seen: h.clock.iso(), last_seen: h.clock.iso() }).execute();
    expect((await h.flush()).action).toBe('applied');
    expect(await h.liveRows<{ uid: string; body: string }>('notes', 'uid')).toMatchObject([{ uid: noteUid(9), body: 'b' }]);
    expect(await h.sameData()).toEqual([]);
    const ops = (await h.main.kysely.selectFrom('backup_journal').select('op').execute()).map((r) => r.op);
    expect(ops).toEqual([]); // pruned after the batch
  });

  it('orders by the commit sequence, not by the transaction id (a later transaction may commit first)', async () => {
    h = await createHarness();
    await h.enable();
    await h.addNote(noteUid(1), 'start');
    await h.flush();
    // Two source transactions: txid 900 started first but committed second (sequence order wins)
    const img = (body: string) => JSON.stringify({ uid: noteUid(1), body, user_id: 2, position: 0, created_at: h.clock.iso(), updated_at: h.clock.iso() });
    const key = JSON.stringify({ uid: noteUid(1) });
    const head = await readHead(h.main.kysely);
    await sql`select setval('backup_commit_seq', ${head + 10})`.execute(h.main.kysely);
    await h.main.kysely.transaction().execute(async (trx) => {
      await sql`alter table backup_txn disable trigger user`.execute(trx);
      await trx
        .insertInto('backup_txn')
        .values([
          { txid: 900, commit_seq: head + 2, created_at: h.clock.iso(), committed_at: h.clock.iso() },
          { txid: 901, commit_seq: head + 1, created_at: h.clock.iso(), committed_at: h.clock.iso() },
        ])
        .execute();
      await trx
        .insertInto('backup_journal')
        .values([
          { txid: 900, tbl: 'notes', op: 'U', old_key: key, new_key: key, image: img('from the transaction that committed last') },
          { txid: 901, tbl: 'notes', op: 'U', old_key: key, new_key: key, image: img('from the transaction that committed first') },
        ])
        .execute();
      await sql`alter table backup_txn enable trigger user`.execute(trx);
    });
    const plan = await planBatch(h.main.kysely, head);
    expect(plan?.txns.map((t) => t.txid)).toEqual([901, 900]);
    expect((await h.flush()).action).toBe('applied');
    expect((await h.liveRows<{ body: string }>('notes'))[0]?.body).toBe('from the transaction that committed last');
  });

  it('groups journal rows into statements without repeating a key and keeps their order', () => {
    const k = (n: number) => JSON.stringify({ uid: noteUid(n) });
    const runs = buildRuns([
      { id: 1, txid: 1, tbl: 'notes', op: 'I', oldKey: null, newKey: k(1), image: '{}' },
      { id: 2, txid: 1, tbl: 'notes', op: 'I', oldKey: null, newKey: k(2), image: '{}' },
      { id: 3, txid: 1, tbl: 'notes', op: 'U', oldKey: k(1), newKey: k(1), image: '{}' },
      { id: 4, txid: 1, tbl: 'notes', op: 'D', oldKey: k(2), newKey: null, image: null },
      { id: 5, txid: 1, tbl: 'notes', op: 'U', oldKey: k(3), newKey: k(4), image: '{}' },
      { id: 6, txid: 1, tbl: 'tabs', op: 'T', oldKey: null, newKey: null, image: null },
    ]);
    expect(runs.map((r) => `${r.table.name}:${r.kind}:${r.items.length}`)).toEqual(['notes:upsert:2', 'notes:upsert:1', 'notes:delete:2', 'notes:upsert:1', 'tabs:truncate:1']);
  });
});

describe('AP2_BACKUP_SYNC · idle interval of 5 s (fake clock)', () => {
  it('waits until 5 s pass without a new commit; every commit restarts the interval', async () => {
    h = await createHarness();
    await h.enable();
    await h.addNote(noteUid(1), 'one');
    expect((await h.tick()).action).toBe('waiting');
    h.clock.advance(4000);
    await h.addNote(noteUid(2), 'two'); // restarts the interval
    expect((await h.tick()).action).toBe('waiting');
    h.clock.advance(4999);
    expect(await h.tick()).toMatchObject({ action: 'waiting', remainingMs: 1 });
    expect(await h.liveRows('notes')).toEqual([]);
    h.clock.advance(1);
    expect(await h.tick()).toMatchObject({ action: 'applied', batches: 1 });
    expect((await h.liveRows<{ uid: string }>('notes', 'uid')).map((r) => r.uid)).toEqual([noteUid(1), noteUid(2)]);
    const st = await readState(h.main.kysely);
    expect(st.lastAppliedAt).toBe(h.clock.iso());
    expect((await h.service.status()).pending.transactions).toBe(0);
  });

  it('under sustained load the optional cap lets a batch through; at rest it changes nothing', async () => {
    h = await createHarness({ maxWaitMs: 12_000 });
    await h.enable();
    await h.addNote(noteUid(0), 'first');
    await h.tick();
    // A commit every second: the idle interval never ends
    let applied = -1;
    for (let s = 1; s <= 15; s++) {
      h.clock.advance(1000);
      await h.addNote(noteUid(s), `n${s}`);
      if ((await h.tick()).action === 'applied' && applied < 0) applied = s;
    }
    expect(applied).toBe(12);
    // At rest: applied exactly after the idle interval, long before the cap
    await h.flush();
    await h.addNote(noteUid(99), 'rest');
    await h.tick();
    h.clock.advance(4999);
    expect((await h.tick()).action).toBe('waiting');
    h.clock.advance(1);
    expect((await h.tick()).action).toBe('applied');
  });

  it('shows the last good copy and the changes still waiting', async () => {
    h = await createHarness();
    await h.enable();
    await h.addNote(noteUid(1), 'a');
    await h.addNote(noteUid(2), 'b');
    const st = await h.service.status();
    expect(st.health).toBe('pending');
    expect(st.pending.transactions).toBe(2);
    expect(st.pending.oldestAt).not.toBeNull();
    expect(st.lastCopy.at).not.toBeNull();
    await h.flush();
    const after = await h.service.status();
    expect(after.health).toBe('up-to-date');
    expect(after.pending.transactions).toBe(0);
    expect(after.lastCopy.seq).toBe(await readHead(h.main.kysely));
  });
});

describe('AP2_BACKUP_SYNC · checkpoint, lost answer, crash and restart', () => {
  it('a lost answer after the batch committed is not applied again (the checkpoint moved with it)', async () => {
    let lose = true;
    let statements = 0;
    h = await createHarness({
      hooks: {
        apply: {
          afterStatement: () => {
            statements++;
          },
          afterCommit: () => {
            if (lose) {
              lose = false;
              throw Object.assign(new Error('Connection terminated unexpectedly'), { code: 'ECONNRESET' });
            }
          },
        },
      },
    });
    await h.enable();
    await h.addNote(noteUid(1), 'a');
    await h.tick();
    h.clock.advance(5000);
    const first = await h.tick();
    expect(first).toMatchObject({ action: 'failed', failure: { kind: 'unreachable' } });
    const cp = await readCheckpoint(h.backup.kysely);
    expect(cp?.commitSeq).toBe(await readHead(h.main.kysely));
    const before = statements;
    h.clock.advance(BACKUP.retryTransientMinMs);
    const second = await h.tick();
    expect(second.action).toBe('caught-up');
    expect(statements).toBe(before); // nothing applied twice
    expect(await h.sameData()).toEqual([]);
    expect((await h.service.status()).incident).toBeNull();
    // The journal of the applied batch is pruned and the mirror is right
    expect(await h.main.kysely.selectFrom('backup_txn').select('txid').execute()).toEqual([]);
    expect((await readState(h.main.kysely)).lastAppliedSeq).toBe(cp?.commitSeq);
  });

  it('a batch applied twice gives the same backup (idempotent)', async () => {
    h = await createHarness();
    await h.enable();
    await h.addNote(noteUid(1), 'a');
    await h.setNote(noteUid(1), 'b');
    await h.addNote(noteUid(2), 'c');
    const cp = await readCheckpoint(h.backup.kysely);
    if (!cp) throw new Error('no checkpoint');
    const plan = await planBatch(h.main.kysely, cp.commitSeq);
    if (!plan) throw new Error('no plan');
    expect(await applyBatch(h.main, h.backup, BACKUP.schemas.live, { generation: cp.generation, seq: cp.commitSeq }, plan, h.clock.iso())).toMatchObject({ kind: 'applied' });
    // The same batch again: refused by the checkpoint…
    expect(await applyBatch(h.main, h.backup, BACKUP.schemas.live, { generation: cp.generation, seq: cp.commitSeq }, plan, h.clock.iso())).toEqual({ kind: 'moved', seq: plan.toSeq });
    // …and even forced (checkpoint put back), it leaves the same rows
    await sql`update backup_checkpoint set commit_seq = ${cp.commitSeq}`.execute(h.backup.kysely);
    expect(await applyBatch(h.main, h.backup, BACKUP.schemas.live, { generation: cp.generation, seq: cp.commitSeq }, plan, h.clock.iso())).toMatchObject({ kind: 'applied' });
    expect(await h.liveRows<{ uid: string; body: string }>('notes', 'uid')).toMatchObject([
      { uid: noteUid(1), body: 'b' },
      { uid: noteUid(2), body: 'c' },
    ]);
    expect(await h.sameData()).toEqual([]);
  });

  it('a crash in the middle of a batch loses nothing: another worker resumes from the checkpoint after the lease', async () => {
    let crash = true;
    h = await createHarness({
      hooks: {
        apply: {
          afterStatement: () => {
            if (crash) throw new Error('worker killed');
          },
        },
      },
    });
    await h.enable();
    for (let i = 1; i <= 5; i++) await h.addNote(noteUid(i), `n${i}`);
    await h.tick();
    h.clock.advance(5000);
    const failed = await h.tick();
    expect(failed.action).toBe('failed');
    const cp = await readCheckpoint(h.backup.kysely);
    expect(await h.liveRows('notes')).toEqual([]);
    crash = false;
    // The first worker is gone; the second one waits for its lease to expire
    const w2 = h.newWorker('w2');
    expect((await h.tick(w2)).action).toBe('not-leader');
    h.clock.advance(BACKUP.leaseMs + 1);
    await h.tickUntil((r) => r.action === 'applied', { w: w2, stepMs: 1000 });
    expect((await readCheckpoint(h.backup.kysely))?.commitSeq).toBeGreaterThan(cp?.commitSeq ?? 0);
    expect((await h.liveRows('notes')).length).toBe(5);
    expect(await h.sameData()).toEqual([]);
  });

  it('a restarted worker goes on from the checkpoint of the backup without losing or repeating', async () => {
    h = await createHarness();
    await h.enable();
    await h.addNote(noteUid(1), 'a');
    await h.flush();
    await h.addNote(noteUid(2), 'b');
    await h.worker.stop();
    const w2 = h.newWorker('w1'); // the same container, restarted
    await h.tick(w2);
    h.clock.advance(5000);
    expect((await h.tick(w2)).action).toBe('applied');
    expect(await h.sameData()).toEqual([]);
  });
});
