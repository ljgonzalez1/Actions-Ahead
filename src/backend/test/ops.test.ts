import type { OpResponse } from '@plan/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withAccount } from '../src/db/util.ts';
import { userOf, type AppDeps } from '../src/http/context.ts';
import { deadlineFor } from '../src/services/ack.ts';
import { ANA, codeOf, startApp, type Client, type TestApp } from './helpers.ts';

/**
 * Changes that can be asked about (APP_TIMEOUT_BACKEND, _FRONTEND, _ROLLBACK): a test route writes
 * a row of app_settings through withAccount, after waiting before the transaction («before») and
 * inside it («inside»), so every moment of a change can be reached.
 */

const EARLY_MS = 300;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function testRoutes(app: FastifyInstance, deps: AppDeps): void {
  app.post('/api/test/write', { config: { op: true } }, async (req: FastifyRequest) => {
    const me = userOf(req);
    const b = (req.body ?? {}) as { key?: string; before?: number; inside?: number; fail?: boolean; failAfter?: boolean };
    const deadline = deadlineFor(req, deps.cfg, 'minor');
    await sleep(b.before ?? 0);
    await withAccount(deps.db, me.id, deadline.remaining(), async (trx) => {
      await sleep(b.inside ?? 0);
      if (b.fail) throw new Error('broken on purpose');
      const now = new Date().toISOString();
      const row = await trx.selectFrom('app_settings').select('value').where('key', '=', `t:${b.key}`).executeTakeFirst();
      const n = Number(row?.value ?? 0) + 1;
      if (row) await trx.updateTable('app_settings').set({ value: String(n), updated_at: now }).where('key', '=', `t:${b.key}`).execute();
      else await trx.insertInto('app_settings').values({ key: `t:${b.key}`, value: String(n), updated_at: now }).execute();
      deadline.check();
    });
    if (b.failAfter) throw new Error('broken after the commit');
    return { key: b.key, written: true };
  });
}

let t: TestApp;
let ana: Client;
beforeAll(async () => {
  t = await startApp({ OPS_EARLY_REPLY_MS: String(EARLY_MS), OPS_FLEX_MS: '10000' }, testRoutes);
  ana = await t.login(ANA);
});
afterAll(async () => t.close());

/** How many times the change of `key` was applied */
const writes = async (key: string): Promise<number> => Number((await t.db.kysely.selectFrom('app_settings').select('value').where('key', '=', `t:${key}`).executeTakeFirst())?.value ?? 0);
const op = (id: string) => ({ 'x-op-id': id });
const opOf = async (id: string) => (await ana.get(`/api/ops/${id}`)).json() as OpResponse;

describe('changes that can be asked about', () => {
  it('works as before without an identifier', async () => {
    const r = await ana.post('/api/test/write', { key: 'plain' });
    expect(r.statusCode).toBe(200);
    expect(await writes('plain')).toBe(1);
  });

  it('keeps the answer: asking gives it, and a retry gets it without applying the change twice', async () => {
    const id = 'op-quick-0001';
    const r = await ana.post('/api/test/write', { key: 'quick' }, op(id));
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ key: 'quick', written: true });
    expect((await opOf(id)).op).toMatchObject({ id, status: 'done', httpStatus: 200, result: { key: 'quick', written: true } });
    const again = await ana.post('/api/test/write', { key: 'quick' }, op(id));
    expect(again.statusCode).toBe(200);
    expect(again.headers['x-op-replay']).toBe('1');
    expect(again.json()).toEqual({ key: 'quick', written: true });
    expect(await writes('quick')).toBe(1);
  });

  it('answers «in progress» when the change is slow, carries on, and keeps its result (late answer)', async () => {
    const id = 'op-slow-0001';
    const t0 = Date.now();
    const r = await ana.post('/api/test/write', { key: 'slow', before: 900 }, op(id));
    expect(r.statusCode).toBe(202);
    expect(Date.now() - t0).toBeLessThan(900);
    expect((r.json() as OpResponse).op).toMatchObject({ id, status: 'running' });
    // A retry while it runs does not run it again
    const dup = await ana.post('/api/test/write', { key: 'slow', before: 900 }, op(id));
    expect(dup.statusCode).toBe(202);
    for (let i = 0; i < 30 && (await opOf(id)).op.status !== 'done'; i++) await sleep(100);
    expect((await opOf(id)).op).toMatchObject({ status: 'done', httpStatus: 200, result: { key: 'slow', written: true } });
    expect(await writes('slow')).toBe(1);
  });

  it('keeps a failed operation and refuses another body under the same ID', async () => {
    const id = 'op-fail-0001';
    const r = await ana.post('/api/test/write', { key: 'fail', fail: true }, op(id));
    expect(r.statusCode).toBe(500);
    expect((await opOf(id)).op).toMatchObject({ status: 'failed', httpStatus: 500 });
    // v0.8.3 (AP2_DB_ESCRITURAS): a retry is the same request (the same body); another body is refused
    const again = await ana.post('/api/test/write', { key: 'fail', fail: true }, op(id));
    expect(again.statusCode).toBe(409);
    expect(await writes('fail')).toBe(0);
    const other = await ana.post('/api/test/write', { key: 'fail' }, op(id));
    expect(other.statusCode).toBe(409);
    expect(codeOf(other)).toBe('op-mismatch');
  });

  it('a change given up before its commit is never applied (the only rollback)', async () => {
    const id = 'op-giveup-0001';
    const pending = ana.post('/api/test/write', { key: 'giveup', before: 700 }, op(id));
    await sleep(100);
    const a = (await ana.post(`/api/ops/${id}/abandon`)).json() as OpResponse;
    expect(a.op.status).toBe('abandoned');
    expect((await pending).statusCode).toBe(202);
    await sleep(900);
    expect(await writes('giveup')).toBe(0);
    expect((await opOf(id)).op.status).toBe('abandoned');
    // The same identifier is refused afterwards
    const late = await ana.post('/api/test/write', { key: 'giveup' }, op(id));
    expect(late.statusCode).toBe(409);
    expect(codeOf(late)).toBe('op-abandoned');
    expect(await writes('giveup')).toBe(0);
  });

  it('a change given up in the middle of its commit is kept: its lost confirmation is recovered, not undone', async () => {
    const id = 'op-commit-0001';
    const pending = ana.post('/api/test/write', { key: 'commit', inside: 600 }, op(id));
    await sleep(150);
    // Waits for the commit (the row of the change is locked until then)
    const a = (await ana.post(`/api/ops/${id}/abandon`)).json() as OpResponse;
    expect(['applied', 'done']).toContain(a.op.status);
    await pending;
    expect(await writes('commit')).toBe(1);
    expect((await opOf(id)).op.status).toBe('done');
  });

  it('a request that never arrived is refused if it arrives after the app gave it up', async () => {
    const id = 'op-never-0001';
    const a = (await ana.post(`/api/ops/${id}/abandon`)).json() as OpResponse;
    expect(a.op.status).toBe('abandoned');
    const late = await ana.post('/api/test/write', { key: 'never' }, op(id));
    expect(codeOf(late)).toBe('op-abandoned');
    expect(await writes('never')).toBe(0);
  });

  it('a change that committed and broke afterwards stays applied (the app reloads)', async () => {
    const id = 'op-after-0001';
    const r = await ana.post('/api/test/write', { key: 'after', failAfter: true }, op(id));
    expect(r.statusCode).toBe(500);
    // Not «failed»: it was applied (its answer is unknown)
    expect((await opOf(id)).op).toMatchObject({ status: 'applied', result: null });
    // A retry with a different body must be rejected: one ID belongs to one request.
    const different = await ana.post('/api/test/write', { key: 'after' }, op(id));
    expect(different.statusCode).toBe(409);
    expect(codeOf(different)).toBe('invalid-body');
    // An identical retry only reports the committed operation, without executing it again.
    const again = await ana.post('/api/test/write', { key: 'after', failAfter: true }, op(id));
    expect(again.statusCode).toBe(202);
    expect((again.json() as OpResponse).op).toMatchObject({ status: 'applied', result: null });
    expect(await writes('after')).toBe(1);
  });

  it('identifiers are checked, belong to their account and to one route', async () => {
    expect(codeOf(await ana.post('/api/test/write', { key: 'bad' }, op('short')))).toBe('invalid-body');
    expect(codeOf(await ana.get('/api/ops/x'))).toBe('invalid-body');
    expect(codeOf(await ana.get('/api/ops/op-unknown-0001'))).toBe('op-unknown');
    // Another route with the same identifier
    await ana.post('/api/test/write', { key: 'route' }, op('op-route-0001'));
    const r = await ana.put('/api/tabs/order', { order: [] }, op('op-route-0001'));
    expect(r.statusCode).toBe(409);
    expect(codeOf(r)).toBe('invalid-body');
  });

  it('a change of the plan answers the same way through the real routes', async () => {
    const id = 'op-tab-0001';
    const r = await ana.post('/api/tabs', { name: 'Viajes', icon: null, color: null }, op(id));
    expect(r.statusCode).toBe(200);
    const again = await ana.post('/api/tabs', { name: 'Viajes', icon: null, color: null }, op(id));
    expect(again.json()).toEqual(r.json());
    const tabs = (await ana.ok<{ tabs: Array<{ name: string }> }>(ana.get('/api/plan'))).tabs.filter((x) => x.name === 'Viajes');
    expect(tabs).toHaveLength(1);
  });

  it('the deadline of a change with an identifier has the window of flexibility', () => {
    const fake = (opId: string | null) => ({ headers: { 'x-ack-timeout': '2000' }, opId }) as unknown as FastifyRequest;
    const base = deadlineFor(fake(null), t.cfg, 'minor').remaining();
    const flex = deadlineFor(fake('op-flex-0001'), t.cfg, 'minor').remaining();
    // The two deadlines are made and read a moment apart: a millisecond of the clock either way
    expect(flex - base).toBeGreaterThan(9_900);
    expect(flex - base).toBeLessThanOrEqual(10_050);
  });

  it('old results are pruned', async () => {
    await t.db.kysely.updateTable('operations').set({ created_at: '2000-01-01T00:00:00.000Z' }).where('op_id', '=', 'op-quick-0001').execute();
    expect(await t.deps.ops.prune()).toBeGreaterThanOrEqual(1);
    expect(codeOf(await ana.get('/api/ops/op-quick-0001'))).toBe('op-unknown');
  });
});
