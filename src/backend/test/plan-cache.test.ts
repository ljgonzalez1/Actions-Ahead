import type { EditResponse, PlanResponse } from '@plan/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Deadline } from '../src/services/ack.ts';
import { Audit } from '../src/services/audit.ts';
import { Plans } from '../src/services/plans.ts';
import { ANA, startApp, uid, type Client, type TestApp } from './helpers.ts';

/**
 * REQ_BACKUP_RESTORE · every API replica keeps compiled plans in memory. A restore rewinds the
 * revisions, so a number may later name another document (an edit on another replica after the
 * restore): a replica that kept the discarded document must never serve or edit it.
 */

let t: TestApp;
let ana: Client;
let anaId: number;
const LINE = uid('linecache');
const STEP = uid('stepcache');

beforeAll(async () => {
  t = await startApp();
  ana = await t.login(ANA);
  anaId = Number((await t.db.kysely.selectFrom('users').select('id').where('username', '=', ANA.username).executeTakeFirstOrThrow()).id);
  const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
  await ana.ok<EditResponse>(ana.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'line.create', uid: LINE, line: { name: 'House' } }, { op: 'step.create', uid: STEP, line: LINE, step: { title: 'Buy paint' } }] }));
}, 60_000);
afterAll(async () => t.close());

const titleIn = (p: PlanResponse) => p.document.lines.flatMap((l) => l.steps).find((s) => s.uid === STEP)?.title;
const rename = async (title: string) => {
  const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
  return ana.ok<EditResponse>(ana.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'step.update', uid: STEP, set: { title } }] }));
};

describe('REQ_BACKUP_RESTORE · compiled plans after a restore', () => {
  it('a replica that kept a discarded revision reads and edits the restored branch, with its hash', async () => {
    // Replica A: another instance of the service on the same database, with its own memory
    const replicaA = new Plans(t.cfg, t.db, new Audit(t.db));
    replicaA.attachments = t.deps.plans.attachments;
    const before = await t.db.kysely.selectFrom('plans').selectAll().where('user_id', '=', anaId).executeTakeFirstOrThrow();
    // The discarded branch: «Paint the room» at revision N+1, read (and kept) by replica A
    const discarded = await rename('Paint the room');
    expect(titleIn(await replicaA.snapshot(anaId))).toBe('Paint the room');
    // The restore: the stored plan goes back to revision N
    await t.db.kysely.updateTable('plans').set({ rev: before.rev, document: before.document, hash: before.hash }).where('user_id', '=', anaId).execute();
    // Another replica edits the restored plan: a different document at the same revision N+1
    const branch = await rename('Clean the kitchen');
    expect(branch.rev).toBe(discarded.rev);
    const stored = await t.db.kysely.selectFrom('plans').select(['hash']).where('user_id', '=', anaId).executeTakeFirstOrThrow();
    // Replica A serves the restored branch with the matching hash, without a restart
    const read = await replicaA.snapshot(anaId);
    expect(titleIn(read)).toBe('Clean the kitchen');
    expect(read.hash).toBe(stored.hash);
    expect((await replicaA.current(anaId)).doc.lines.flatMap((l) => l.steps).find((s) => s.uid === STEP)?.title).toBe('Clean the kitchen');
    // And edits it (never the discarded document)
    const edited = await replicaA.edit({ id: anaId, username: ANA.username }, { rev: branch.rev, ops: [{ op: 'step.update', uid: STEP, set: { title: 'Clean the whole kitchen' } }] }, new Deadline(Date.now() + 10_000), '10.0.0.1');
    expect(edited.rev).toBe(branch.rev + 1);
    expect(titleIn(await ana.ok<PlanResponse>(ana.get('/api/plan')))).toBe('Clean the whole kitchen');
  });

  it('an unchanged document is not compiled again (the cache is still used)', async () => {
    const replica = new Plans(t.cfg, t.db, new Audit(t.db));
    const a = await replica.current(anaId);
    const b = await replica.current(anaId);
    expect(b).toBe(a);
  });
});
