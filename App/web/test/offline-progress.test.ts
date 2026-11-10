import type { IntentResponse, PlanResponse } from '@plan/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OfflineQueue } from '../src/app/offline.ts';

/** Persisted queue and API responses; no browser storage or live server is needed. */
const fake = vi.hoisted(() => ({
  queue: null as OfflineQueue | null,
  state: {} as Record<string, unknown>,
  receipt: { id: 'first', status: 'running', httpStatus: null, result: null } as Record<string, unknown>,
  abandonment: { id: 'first', status: 'abandoned', httpStatus: 409, result: null } as Record<string, unknown>,
  abandonFails: false,
  operations: 0,
  abandons: 0,
  replays: 0,
  merges: 0,
}));

vi.mock('../src/app/offline.ts', () => ({
  accessOfflineQueue: async (_uid: string, edit?: (before: OfflineQueue | null) => OfflineQueue | null) => {
    if (edit) fake.queue = edit(fake.queue);
    return fake.queue;
  },
  deviceId: () => 'test-device',
}));
vi.mock('../src/app/api.ts', () => ({
  ApiError: class ApiError extends Error { constructor(public status: number, public code: string) { super(code); } },
  api: {
    operation: async () => { fake.operations++; return fake.receipt; },
    abandonOperation: async () => {
      fake.abandons++;
      if (fake.abandonFails) throw new TypeError('Connection interrupted');
      return fake.abandonment;
    },
    replayIntent: async () => { fake.replays++; throw new Error('An existing running receipt must never be replayed'); },
  },
}));
vi.mock('../src/app/plan.ts', () => ({
  mergeRecords: () => { fake.merges++; },
  rememberPlan: () => undefined,
  planOf: () => null,
  stateByKey: () => ({}),
}));
vi.mock('../src/app/ops.ts', () => ({ newOpId: () => 'test-id' }));
vi.mock('../src/app/store.ts', () => ({
  getState: () => fake.state,
  update: (value: Record<string, unknown>) => { Object.assign(fake.state, value); },
}));

const anchor = 1_800_000_000_000;
const planUid = 'plan-one';
function queue(runningSince?: number): OfflineQueue {
  return {
    anchor: { at: anchor, token: 'anchor', device: 'test-device', planUid },
    base: { seq: 1, hash: 'original' },
    entries: [{
      id: 'first',
      request: { intent: { type: 'check', nodeId: 'step-1' }, version: 0 },
      projection: {},
      ...(runningSince === undefined ? {} : { runningSince }),
    }],
  };
}
const snapshot = (serverNow: number) => ({ serverNow, document: { plan: { uid: planUid } } }) as PlanResponse;

let mod: typeof import('../src/app/offlineProgress.ts');

async function replay(serverNow: number): Promise<void> {
  mod.replayPendingProgress(snapshot(serverNow));
  // Reconciliation completes through IndexedDB/API promises; allow its finally handler to finish.
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(async () => {
  vi.stubGlobal('navigator', { locks: null });
  fake.queue = queue();
  fake.state = {
    session: { uid: 'user-1' }, conn: 'live',
    head: { seq: 1, hash: 'original' },
    config: { ops: { flexMs: 13_000 } },
    offlineCount: 1, offlineReview: false,
  };
  fake.receipt = { id: 'first', status: 'running', httpStatus: null, result: null };
  fake.abandonment = { id: 'first', status: 'abandoned', httpStatus: 409, result: null };
  fake.abandonFails = false;
  fake.operations = fake.abandons = fake.replays = fake.merges = 0;
  mod = await import('../src/app/offlineProgress.ts');
});
afterEach(() => vi.unstubAllGlobals());

describe('offline replay with a stranded running operation', () => {
  it('records the first running observation and does not abandon a recent worker', async () => {
    await replay(anchor + 1_000);
    expect(fake.queue?.entries[0]?.runningSince).toBe(anchor + 1_000);
    await replay(anchor + 2_000);
    expect(fake.abandons).toBe(0);
    expect(fake.replays).toBe(0);
    expect(fake.queue?.review).toBeUndefined();
  });

  it('bounds a stopped worker and exposes recovery without losing queued requests', async () => {
    fake.queue?.entries.push({ id: 'later', request: { intent: { type: 'check', nodeId: 'step-2' }, version: 0 }, projection: {} });
    await replay(anchor + 1_000);
    await replay(anchor + 61_000);
    expect(fake.abandons).toBe(1);
    expect(fake.queue?.review).toBe(true);
    expect(fake.state.offlineReview).toBe(true);
    expect(fake.queue?.entries.map((entry) => entry.id)).toEqual(['first', 'later']);
    expect(fake.replays).toBe(0);
  });

  it('settles running immediately once the six-hour replay window has expired', async () => {
    await replay(anchor + 6 * 60 * 60 * 1000 + 1);
    expect(fake.abandons).toBe(1);
    expect(fake.queue?.review).toBe(true);
    expect(fake.queue?.entries).toHaveLength(1);
    expect(fake.replays).toBe(0);
  });

  it('recovers an operation committed just before abandonment instead of replaying it', async () => {
    fake.queue = queue(anchor + 1_000);
    const committed: IntentResponse = {
      seq: 2,
      hash: 'confirmed',
      records: {
        'step-1': {
          version: 1,
          checked: true,
          choice: null,
          value: null,
          iteration: 0,
          doneAt: new Date(anchor).toISOString(),
          failedAck: null,
          updatedAt: new Date(anchor).toISOString(),
        },
      },
      msg: { code: 'done', params: { title: 'Step 1' } },
    };
    fake.abandonment = { id: 'first', status: 'done', httpStatus: 200, result: committed };
    await replay(anchor + 61_000);
    expect(fake.abandons).toBe(1);
    expect(fake.replays).toBe(0);
    expect(fake.merges).toBe(1);
    expect(fake.queue).toBeNull();
    expect(fake.state.offlineReview).toBe(false);
  });

  it('exposes manual review when abandonment cannot be confirmed', async () => {
    fake.queue = queue(anchor + 1_000);
    fake.abandonFails = true;
    await replay(anchor + 61_000);
    expect(fake.abandons).toBe(1);
    expect(fake.queue?.review).toBe(true);
    expect(fake.queue?.entries).toHaveLength(1);
    expect(fake.replays).toBe(0);
  });
});
