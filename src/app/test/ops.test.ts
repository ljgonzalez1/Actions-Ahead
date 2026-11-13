import type { OpInfo } from '@plan/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * The browser side of changes that can be asked about (REQ_TIMEOUT_FRONTEND / _ROLLBACK), against
 * a fake API that keeps the result of each identifier like the real one (api/test/ops.test.ts
 * checks the server side): late answers, «in progress», 504 of a proxy, cut connections, retries
 * and lost confirmations.
 */

type Behaviour = 'quick' | 'slow' | 'proxy504' | 'cut' | 'conflict' | 'never' | 'lateCommit' | 'appliedOnly';

interface FakeOp {
  info: OpInfo;
  arrivals: number;
}

const ops = new Map<string, FakeOp>();
let applied = 0;
let behaviour: Behaviour = 'quick';
let cutAbandon = false;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const result = { head: 1, ok: true };

function apply(id: string): void {
  const op = ops.get(id);
  if (!op || op.info.status !== 'running') return;
  applied++;
  op.info = { id, status: 'done', httpStatus: 200, result };
}

async function fakeFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const url = String(input);
  const headers = (init.headers ?? {}) as Record<string, string>;
  const id = headers['X-Op-Id'];
  const m = /^\/api\/ops\/([^/]+)(\/abandon)?$/.exec(url);
  if (m) {
    const op = ops.get(m[1] as string);
    if (m[2]) {
      if (cutAbandon) throw new TypeError('Failed to fetch');
      if (!op) {
        ops.set(m[1] as string, { info: { id: m[1] as string, status: 'abandoned', httpStatus: null, result: null }, arrivals: 0 });
        return json(200, { op: { id: m[1], status: 'abandoned', httpStatus: null, result: null } });
      }
      if (op.info.status === 'running') op.info = { ...op.info, status: 'abandoned' };
      return json(200, { op: op.info });
    }
    if (!op) return json(404, { error: { code: 'op-unknown', message: 'unknown' } });
    return json(200, { op: op.info });
  }
  if (!id) return json(200, result);
  const known = ops.get(id);
  if (known) {
    known.arrivals++;
    if (known.info.status === 'done') return json(200, known.info.result);
    if (known.info.status === 'abandoned') return json(409, { error: { code: 'op-abandoned', message: 'given up' } });
    return json(202, { op: { ...known.info, result: null } });
  }
  switch (behaviour) {
    case 'cut':
      // The first try never reaches the server; the second does
      behaviour = 'quick';
      throw new TypeError('Failed to fetch');
    case 'conflict':
      ops.set(id, { info: { id, status: 'failed', httpStatus: 409, result: null }, arrivals: 1 });
      return json(409, { error: { code: 'state-conflict', message: 'conflict' } });
    case 'never':
      // Registered, never finishes (an instance that stopped)
      ops.set(id, { info: { id, status: 'running', httpStatus: null, result: null }, arrivals: 1 });
      return json(202, { op: { id, status: 'running', httpStatus: null, result: null } });
    case 'appliedOnly':
      ops.set(id, { info: { id, status: 'applied', httpStatus: null, result: null }, arrivals: 1 });
      return json(202, { op: { id, status: 'running', httpStatus: null, result: null } });
    default:
  }
  ops.set(id, { info: { id, status: 'running', httpStatus: null, result: null }, arrivals: 1 });
  if (behaviour === 'quick') {
    apply(id);
    return json(200, result);
  }
  if (behaviour === 'slow') {
    setTimeout(() => apply(id), 120);
    return json(202, { op: { id, status: 'running', httpStatus: null, result: null } });
  }
  if (behaviour === 'proxy504') {
    setTimeout(() => apply(id), 60);
    return new Response('<html>504 Gateway Time-out</html>', { status: 504, headers: { 'Content-Type': 'text/html' } });
  }
  // lateCommit: applied while the app is about to give it up (the abandon finds it done)
  setTimeout(() => apply(id), 260);
  return json(202, { op: { id, status: 'running', httpStatus: null, result: null } });
}

let mod: typeof import('../src/app/ops.ts');
let http: typeof import('../src/app/http.ts');
const appliedSeen: string[] = [];

beforeAll(async () => {
  (globalThis as unknown as { window: typeof globalThis }).window = globalThis;
  globalThis.fetch = fakeFetch as unknown as typeof fetch;
  http = await import('../src/app/http.ts');
  mod = await import('../src/app/ops.ts');
  // Short times: confirmation 50 ms, ask every 20 ms for 250 ms more
  http.setAckTimes(50, 50);
  http.setOpTimes(20, 250);
  mod.setAppliedHandler((id) => appliedSeen.push(id));
});
afterEach(() => {
  behaviour = 'quick';
  cutAbandon = false;
});

const attempt = (id: string) => () => {
  const ctrl = new AbortController();
  const outcome = fakeFetch('/api/test', { method: 'POST', headers: { 'X-Op-Id': id }, signal: ctrl.signal }).then(
    (res) => mod.outcomeOf(res, '/api/test'),
    () => ({ kind: 'lost' }) as const,
  );
  return { outcome, sent: Promise.resolve(Date.now()), abort: () => ctrl.abort() };
};
const run = (canResend = true) => {
  const id = mod.newOpId();
  return { id, done: mod.runOp<typeof result>(id, 'minor', attempt(id), canResend) };
};

describe('changes that can be asked about (browser)', () => {
  it('uses a quick answer at once', async () => {
    const before = applied;
    await expect(run().done).resolves.toEqual(result);
    expect(applied - before).toBe(1);
  });

  it('identifiers are 32 random hexadecimal characters', () => {
    const a = mod.newOpId();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(mod.newOpId()).not.toBe(a);
  });

  it('«in progress»: asks until the result is there and uses it (a late answer)', async () => {
    behaviour = 'slow';
    const before = applied;
    await expect(run().done).resolves.toEqual(result);
    expect(applied - before).toBe(1);
  });

  it('a 504 of a proxy is not taken as a failure: the result is asked for', async () => {
    behaviour = 'proxy504';
    await expect(run().done).resolves.toEqual(result);
  });

  it('a cut connection: the API never got it, so it is sent again with the same identifier, once applied', async () => {
    behaviour = 'cut';
    const before = applied;
    const r = run();
    await expect(r.done).resolves.toEqual(result);
    expect(applied - before).toBe(1);
    expect(ops.get(r.id)?.arrivals).toBe(1);
  });

  it('an error of the API itself is final (nothing is asked, nothing retried)', async () => {
    behaviour = 'conflict';
    const spy = vi.fn(fakeFetch);
    globalThis.fetch = spy as unknown as typeof fetch;
    const r = run();
    await expect(r.done).rejects.toMatchObject({ code: 'state-conflict', status: 409 });
    expect(spy.mock.calls.filter((c) => String(c[0]).startsWith('/api/ops/'))).toHaveLength(0);
    globalThis.fetch = fakeFetch as unknown as typeof fetch;
  });

  it('the window ends without a result: the change is given up and never applied', async () => {
    behaviour = 'never';
    const r = run();
    const t0 = Date.now();
    await expect(r.done).rejects.toMatchObject({ code: 'op-abandoned' });
    // Confirmation time + the window (asked every 20 ms meanwhile)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(290);
    expect(ops.get(r.id)?.info.status).toBe('abandoned');
  });

  it('a change made just before the app gives it up: its confirmation is recovered, not undone', async () => {
    behaviour = 'lateCommit';
    http.setOpTimes(400, 250);
    const before = applied;
    const r = run();
    await expect(r.done).resolves.toEqual(result);
    expect(applied - before).toBe(1);
    http.setOpTimes(20, 250);
  });

  it('applied without a kept answer: the app is told to bring the plan up to date', async () => {
    behaviour = 'appliedOnly';
    const r = run();
    await expect(r.done).rejects.toMatchObject({ code: 'op-applied' });
    expect(appliedSeen).toContain(r.id);
  });

  it('when even giving up gets no answer, it is settled once the connection is back', async () => {
    behaviour = 'lateCommit';
    cutAbandon = true;
    http.setOpTimes(400, 100);
    const r = run();
    await expect(r.done).rejects.toMatchObject({ code: 'ack-timeout' });
    expect(mod.unresolvedOps()).toBe(1);
    cutAbandon = false;
    await new Promise((ok) => setTimeout(ok, 300));
    // It was made meanwhile: reported, and the plan is brought up to date
    expect(await mod.reconcileOps()).toBe(1);
    expect(appliedSeen).toContain(r.id);
    expect(mod.unresolvedOps()).toBe(0);
    http.setOpTimes(20, 250);
  });
});
