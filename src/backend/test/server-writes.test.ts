import type { EditResponse, OpResponse, PlanResponse, SyncResponse, UploadPreviewResponse } from '@plan/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/http/app.ts';
import { createServices } from '../src/wiring.ts';
import { ANA, Client, codeOf, quiet, startApp, uid, type TestApp } from './helpers.ts';
import { FORMAT_VERSION } from '@plan/config';

/**
 * Server area · writes between replicas (REQ_DB_WRITES, REQ_API_CONTRACT, REQ_SYNC_CONTENT): two
 * API instances over the same database edit the same step and different steps; a failure before the
 * commit; a response lost after the commit (the answer kept in the same transaction is replayed); a
 * strong ETag with If-Match / If-None-Match; the content revision of the change channel.
 */

let t: TestApp;
let a: Client;
let b: Client;
let closeSecond: () => Promise<void>;
const U = { plan: uid('planreplicas'), line: uid('linereplicas'), s1: uid('stepone'), s2: uid('steptwo') };
const YAML = `format: ${FORMAT_VERSION}\nplan:\n  uid: "${U.plan}"\n  title: Replicas\n  start: 2026-11-01\nlines:\n  - uid: "${U.line}"\n    id: L\n    name: Line\n    steps:\n      - { uid: "${U.s1}", id: S1, title: One }\n      - { uid: "${U.s2}", id: S2, title: Two }\n`;
const op = (id: string) => ({ 'x-op-id': id });

beforeAll(async () => {
  t = await startApp();
  a = await t.login(ANA);
  // A second replica: its own services (its own caches) over the same database and storage
  const deps2 = await createServices(t.cfg, t.db, quiet, { store: t.store });
  const app2 = buildApp(deps2);
  await app2.ready();
  b = new Client(app2, '10.0.9.9');
  b.cookie = a.cookie;
  closeSecond = async () => {
    deps2.outbox.stop();
    await app2.close();
    await deps2.worker.stop();
  };
  const p = await a.ok<UploadPreviewResponse>(a.post('/api/plan/upload/preview', { files: [{ name: 'tasks.yaml', text: YAML }], route: 'replace' }));
  await a.ok(a.post('/api/plan/upload/apply', { token: p.token, confirmations: ['replace-plan', 'lose-content'] }));
});
afterAll(async () => {
  await closeSecond();
  await t.close();
});

const plan = (c: Client = a) => c.ok<PlanResponse>(c.get('/api/plan'));
const edit = (c: Client, rev: number, ops: unknown[], headers: Record<string, string> = {}) => c.post('/api/plan/edit', { rev, ops }, headers);

describe('two replicas editing at once', () => {
  it('the same step from the same revision: one wins, the other gets 409 with the current and base revisions', async () => {
    const base = (await plan()).rev;
    const [r1, r2] = await Promise.all([edit(a, base, [{ op: 'step.update', uid: U.s1, set: { title: 'One (A)' } }]), edit(b, base, [{ op: 'step.update', uid: U.s1, set: { title: 'One (B)' } }])]);
    const codes = [r1.statusCode, r2.statusCode].sort();
    expect(codes).toEqual([200, 409]);
    const lost = r1.statusCode === 409 ? r1 : r2;
    expect(codeOf(lost)).toBe('plan-conflict');
    expect((lost.json() as { error: { params: Record<string, number> } }).error.params).toEqual({ rev: base + 1, base });
    const after = await plan(b);
    expect(after.rev).toBe(base + 1);
    expect(['One (A)', 'One (B)']).toContain(after.document.lines[0]?.steps[0]?.title);
  });

  it('different steps from the same revision: both are applied (the second is merged)', async () => {
    const base = (await plan()).rev;
    const r1 = await a.ok<EditResponse>(edit(a, base, [{ op: 'step.update', uid: U.s1, set: { title: 'One bis' } }]));
    const r2 = await b.ok<EditResponse>(edit(b, base, [{ op: 'step.update', uid: U.s2, set: { title: 'Two bis' } }]));
    expect([r1.merged, r2.merged]).toEqual([false, true]);
    const after = await plan(b);
    expect(after.rev).toBe(base + 2);
    expect(after.document.lines[0]?.steps.map((s) => s.title)).toEqual(['One bis', 'Two bis']);
  });
  it('groups (REQ_SUBGOAL_MODEL): a group deleted on one device and a step put in it on the other never merge silently', async () => {
    let base = (await plan()).rev;
    await a.ok<EditResponse>(edit(a, base, [{ op: 'group.create', group: { id: 'BOX', name: 'Box' } }]));
    const withGroup = await plan();
    const groupUid = withGroup.document.groups?.find((g) => g.id === 'BOX')?.uid ?? '';
    expect(groupUid).not.toBe('');
    base = withGroup.rev;
    // A deletes the group; B, still on the same revision, puts a step in it
    await a.ok<EditResponse>(edit(a, base, [{ op: 'group.delete', uid: groupUid }]));
    const late = await edit(b, base, [{ op: 'step.update', uid: U.s1, set: { group: 'BOX' } }]);
    expect(late.statusCode).toBe(409);
    expect(codeOf(late)).toBe('plan-conflict');
    const after = await plan(b);
    expect(after.document.groups ?? []).toEqual([]);
    expect(after.document.lines[0]?.steps[0]?.group).toBeUndefined();
    // A change elsewhere from the same old revision is still merged
    const other = await b.ok<EditResponse>(edit(b, base, [{ op: 'step.update', uid: U.s2, set: { title: 'Two, aparte' } }]));
    expect(other.merged).toBe(true);
  });
});

describe('failures around the commit', () => {
  it('a failure before the commit writes nothing; its retry gets the same error', async () => {
    const base = (await plan()).rev;
    let fail = true;
    t.deps.plans.addWriteHook(async (ctx) => {
      if (fail && ctx.reason === 'edit') throw new Error('simulated failure before the commit');
    });
    const body = { rev: base, ops: [{ op: 'step.update', uid: U.s1, set: { title: 'Never' } }] };
    const r = await a.post('/api/plan/edit', body, op('op-before-commit-01'));
    expect(r.statusCode).toBe(500);
    expect((await plan()).rev).toBe(base);
    fail = false;
    const again = await a.post('/api/plan/edit', body, op('op-before-commit-01'));
    expect(again.statusCode).toBe(500);
    expect(again.headers['x-op-replay']).toBe('1');
    expect((await plan()).rev).toBe(base);
  });

  it('a response lost after the commit: the answer kept in the same transaction is replayed, never applied twice', async () => {
    const base = (await plan()).rev;
    const body = { rev: base, ops: [{ op: 'step.update', uid: U.s2, set: { title: 'Two, once' } }] };
    // The replica dies between the commit and keeping the answer (finish never runs)
    const finish = t.deps.ops.finish.bind(t.deps.ops);
    t.deps.ops.finish = async () => undefined;
    const first = await a.post('/api/plan/edit', body, op('op-after-commit-01'));
    t.deps.ops.finish = finish;
    expect(first.statusCode).toBe(200);
    const info = await a.ok<OpResponse>(a.get('/api/ops/op-after-commit-01'));
    expect(info.op.status).toBe('applied');
    expect(info.op.result).toEqual(first.json());
    // The client never got it and sends it again (from the other replica): the same answer, one revision more only
    const again = await b.post('/api/plan/edit', body, op('op-after-commit-01'));
    expect(again.statusCode).toBe(200);
    expect(again.headers['x-op-replay']).toBe('1');
    expect(again.json()).toEqual(first.json());
    expect((await plan()).rev).toBe(base + 1);
    // The same identifier with another body is another change: refused
    const other = await b.post('/api/plan/edit', { ...body, ops: [{ op: 'step.update', uid: U.s2, set: { title: 'Other' } }] }, op('op-after-commit-01'));
    expect(other.statusCode).toBe(409);
    expect(codeOf(other)).toBe('op-mismatch');
  });
});

describe('REQ_API_CONTRACT · strong ETag and preconditions', () => {
  it('GET /api/plan has an ETag; If-None-Match answers 304; If-Match guards an edit (412 when stale)', async () => {
    const r = await a.get('/api/plan');
    const etag = String(r.headers['etag']);
    const p = r.json() as PlanResponse;
    expect(etag).toBe(`"${p.rev}-${p.hash}"`);
    expect((await a.get('/api/plan', { 'if-none-match': etag })).statusCode).toBe(304);
    const ok = await edit(a, p.rev, [{ op: 'step.update', uid: U.s1, set: { title: 'With ETag' } }], { 'if-match': etag });
    expect(ok.statusCode).toBe(200);
    const stale = await edit(a, p.rev + 1, [{ op: 'step.update', uid: U.s2, set: { title: 'Late' } }], { 'if-match': etag });
    expect(stale.statusCode).toBe(412);
    expect(codeOf(stale)).toBe('precondition-failed');
    expect((stale.json() as { error: { params: Record<string, unknown> } }).error.params).toMatchObject({ rev: p.rev + 1, base: etag });
  });
});

describe('REQ_SYNC_CONTENT · the change channel carries the content revision; a gap asks for the snapshot', () => {
  it('reports rev with the head, resets on an unknown head, and device preferences never enter it', async () => {
    const p = await plan();
    const s = await a.ok<SyncResponse>(a.get(`/api/sync?seq=${p.seq}&hash=${p.seqHash}`));
    expect(s).toMatchObject({ reset: false, rev: p.rev, seq: p.seq });
    const gap = await a.ok<SyncResponse>(a.get(`/api/sync?seq=${p.seq}&hash=nope`));
    expect(gap.reset).toBe(true);
    expect(gap.rev).toBe(p.rev);
    await a.ok(a.post('/api/devices', { uuid: '0f8fad5b-d9cb-469f-a165-70867728950e', label: 'CLI' }));
    await a.ok(a.put(`/api/devices/0f8fad5b-d9cb-469f-a165-70867728950e/prefs/${U.plan}`, { version: 0, data: { view: 'board' } }));
    const after = await a.ok<SyncResponse>(a.get(`/api/sync?seq=${p.seq}&hash=${p.seqHash}`));
    expect(after.seq).toBe(p.seq);
  });
});
