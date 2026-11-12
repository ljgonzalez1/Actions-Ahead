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
  snapshots: 0,
  planCalls: 0,
  planFails: false,
  planSnapshot: null as PlanResponse | null,
  receiptForLater: null as Record<string, unknown> | null,
}));

vi.mock('../src/app/offline.ts', () => ({
  accessOfflineQueue: async (_uid: string, edit?: (before: OfflineQueue | null) => OfflineQueue | null) => {
    if (_uid !== 'user-1') return null; // Model IDB's per-account partition.
    if (edit) fake.queue = edit(fake.queue);
    return fake.queue;
  },
  deviceId: () => 'test-device',
  withOfflineReplayLease: async (_uid: string, run: (owned: () => Promise<boolean>) => Promise<void>) => run(async () => true),
}));
vi.mock('../src/app/api.ts', () => {
  class ApiError extends Error { constructor(public status: number, public code: string) { super(code); } }
  return { ApiError, api: {
    operation: async (id: string) => {
      fake.operations++;
      if (id === 'later') {
        if (fake.receiptForLater) return fake.receiptForLater;
        throw new ApiError(404, 'op-unknown');
      }
      return fake.receipt;
    },
    plan: async () => {
      fake.planCalls++;
      if (fake.planFails || !fake.planSnapshot) throw new TypeError('Could not download confirmed plan');
      return fake.planSnapshot;
    },
    abandonOperation: async () => {
      fake.abandons++;
      if (fake.abandonFails) throw new TypeError('Connection interrupted');
      return fake.abandonment;
    },
    replayIntent: async () => { fake.replays++; throw new Error('An existing running receipt must never be replayed'); },
  } };
});
vi.mock('../src/app/plan.ts', () => ({
  applySnapshot: (plan: PlanResponse) => { fake.snapshots++; fake.state.head = { seq: plan.seq, hash: plan.seqHash }; return true; },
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
const serverSnapshot = (serverNow: number, seq: number) => ({ ...snapshot(serverNow), seq, seqHash: `head-${seq}` }) as PlanResponse;
const completed = (seq: number, id = 'step-1'): IntentResponse => ({
  seq, hash: `head-${seq}`,
  records: { [id]: {
    version: 1, checked: true, choice: null, value: null, iteration: 0,
    doneAt: new Date(anchor).toISOString(), failedAck: null, updatedAt: new Date(anchor).toISOString(),
  } },
  msg: { code: 'done', params: { title: id } },
});

function firstEntry(): OfflineQueue['entries'][number] {
  const entry = fake.queue?.entries[0];
  if (!entry) throw new Error('Expected a pending offline entry');
  return entry;
}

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
  fake.operations = fake.abandons = fake.replays = fake.merges = fake.snapshots = fake.planCalls = 0;
  fake.planFails = false;
  fake.planSnapshot = null;
  fake.receiptForLater = null;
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


describe('offline replay after a committed operation without an answer', () => {
  it('does not enter review on applied and later handles done, then the following entry', async () => {
    fake.receipt = { id: 'first', status: 'applied', httpStatus: null, result: null };
    fake.queue?.entries.push({ id: 'later', request: { intent: { type: 'check', nodeId: 'step-2' }, version: 0 }, projection: {} });
    await replay(anchor + 1_000);
    expect(fake.queue?.entries[0]?.appliedSince).toBe(anchor + 1_000);
    expect(fake.queue?.review).toBeUndefined();
    expect(fake.state.offlineReview).toBe(false);
    expect(fake.planCalls).toBe(0);
    expect(fake.replays).toBe(0);

    fake.receipt = { id: 'first', status: 'done', httpStatus: 200, result: completed(2) };
    fake.receiptForLater = { id: 'later', status: 'done', httpStatus: 200, result: completed(3, 'step-2') };
    await replay(anchor + 2_000);
    expect(fake.merges).toBe(2);
    expect(fake.queue).toBeNull();
    expect(fake.state.offlineReview).toBe(false);
    expect(fake.state.head).toEqual({ seq: 3, hash: 'head-3' });
    expect(fake.replays).toBe(0);
  });

  it('recovers a committed change without trusting a later head for remaining entries', async () => {
    fake.queue = queue();
    firstEntry().appliedSince = anchor + 1_000;
    fake.queue.entries.push({ id: 'later', request: { intent: { type: 'check', nodeId: 'step-2' }, version: 0 }, projection: {} });
    fake.receipt = { id: 'first', status: 'applied', httpStatus: null, result: null };
    fake.receiptForLater = { id: 'later', status: 'done', httpStatus: 200, result: completed(3, 'step-2') };
    fake.planSnapshot = serverSnapshot(anchor + 61_000, 2);
    await replay(anchor + 61_000);
    expect(fake.planCalls).toBe(1);
    expect(fake.snapshots).toBe(1);
    expect(fake.queue?.entries.map((entry) => entry.id)).toEqual(['later']);
    expect(fake.queue?.base).toEqual({ seq: 1, hash: 'original' });
    expect(fake.queue?.review).toBe(true);
    expect(fake.state.head).toEqual({ seq: 2, hash: 'head-2' });
    expect(fake.state.offlineReview).toBe(true);
    expect(fake.operations).toBe(1); // The second operation is not sent or acknowledged.
    expect(fake.replays).toBe(0);
  });

  it('recovers applied state even after the six-hour replay window expires', async () => {
    fake.receipt = { id: 'first', status: 'applied', httpStatus: null, result: null };
    fake.planSnapshot = serverSnapshot(anchor + 6 * 60 * 60 * 1_000 + 1, 2);
    await replay(anchor + 6 * 60 * 60 * 1_000 + 1);
    expect(fake.planCalls).toBe(1);
    expect(fake.queue).toBeNull();
    expect(fake.state.offlineReview).toBe(false);
    expect(fake.replays).toBe(0);
    expect(fake.abandons).toBe(0);
  });

  it('keeps the committed entry pending when the plan cannot be fetched', async () => {
    fake.queue = queue();
    firstEntry().appliedSince = anchor + 1_000;
    fake.receipt = { id: 'first', status: 'applied', httpStatus: null, result: null };
    firstEntry().appliedSince = anchor + 1000;
    fake.planFails = true;
    await replay(anchor + 61_000);
    expect(fake.planCalls).toBe(1);
    expect(fake.queue?.entries.map((entry) => entry.id)).toEqual(['first']);
    expect(fake.queue?.review).toBeUndefined();
    expect(fake.state.offlineReview).toBe(false);
    expect(fake.replays).toBe(0);

    fake.planFails = false;
    fake.planSnapshot = serverSnapshot(anchor + 62_000, 2);
    await replay(anchor + 62_000);
    expect(fake.queue).toBeNull();
    expect(fake.state.offlineReview).toBe(false);
  });

  it('offers review only after a fresh snapshot cannot confirm the committed change', async () => {
    fake.queue = queue();
    firstEntry().appliedSince = anchor + 1_000;
    fake.receipt = { id: 'first', status: 'applied', httpStatus: null, result: null };
    fake.planSnapshot = serverSnapshot(anchor + 61_000, 1);
    await replay(anchor + 61_000);
    expect(fake.planCalls).toBe(1);
    expect(fake.snapshots).toBe(0);
    expect(fake.queue?.entries).toHaveLength(1);
    expect(fake.queue?.review).toBe(true);
    expect(fake.replays).toBe(0);
  });

  it('does not replay the second check after another device edits that task', async () => {
    fake.queue = queue();
    firstEntry().appliedSince = anchor + 1_000;
    firstEntry().projection = { 'step-1': completed(2).records['step-1']! };
    fake.queue.entries.push({ id: 'later', request: { intent: { type: 'check', nodeId: 'step-2' }, version: 0 }, projection: {} });
    fake.receipt = { id: 'first', status: 'applied', httpStatus: null, result: null };
    // seq=3 incorporates the first write and an outside plan edit. Kept
    // progress versions remain unchanged by plan edits, so they cannot prove
    // that the second queued check is compatible with this newer plan.
    fake.planSnapshot = { ...serverSnapshot(anchor + 61_000, 3), nodes: completed(2).records };
    fake.receiptForLater = { id: 'later', status: 'done', httpStatus: 200, result: completed(4, 'step-2') };
    await replay(anchor + 61_000);
    expect(fake.queue?.entries.map((entry) => entry.id)).toEqual(['later']);
    expect(fake.queue?.base).toEqual({ seq: 1, hash: 'original' });
    expect(fake.queue?.review).toBe(true);
    expect(fake.operations).toBe(1);
    expect(fake.state.offlineReview).toBe(true);
    expect(fake.replays).toBe(0);
  });

  it('does not advance when the server version is behind the queued projection', async () => {
    fake.queue = queue();
    firstEntry().appliedSince = anchor + 1_000;
    firstEntry().projection = { 'step-1': completed(2).records['step-1']! };
    fake.receipt = { id: 'first', status: 'applied', httpStatus: null, result: null };
    fake.planSnapshot = { ...serverSnapshot(anchor + 61_000, 2), nodes: {} };
    await replay(anchor + 61_000);
    expect(fake.queue?.entries).toHaveLength(1);
    expect(fake.queue?.review).toBe(true);
    expect(fake.snapshots).toBe(0);
    expect(fake.replays).toBe(0);
  });
});

describe('AP2_OFFLINE_CONFLICTO: cross-account and server-anchor fencing', () => {
  it('does not inspect or replay another account queue after a session switch', async () => {
    fake.state.session = { uid: 'user-2' };
    const before = structuredClone(fake.queue);
    await replay(anchor + 1000);
    expect(fake.queue).toEqual(before);
    expect(fake.operations).toBe(0);
    expect(fake.replays).toBe(0);
    expect(fake.abandons).toBe(0);
  });

  it('does not treat a different plan UID as a valid replay anchor', async () => {
    if (!fake.queue) throw new Error('Expected queue');
    fake.queue.anchor.planUid = 'different-plan';
    await replay(anchor + 1_000);
    expect(fake.replays).toBe(0);
    expect(fake.queue?.entries).toHaveLength(1);
    expect(fake.queue?.review).toBe(true);
  });

  it('does not reset a six-hour anchor when the server clock moves backwards', async () => {
    fake.receipt = { id: 'first', status: 'running', httpStatus: null, result: null };
    fake.queue = queue(anchor + 1_000);
    await replay(anchor - 1_000);
    expect(fake.replays).toBe(0);
    expect(fake.queue?.anchor.at).toBe(anchor);
  });

  it('does not automatically send any later FIFO entry while the first receipt is unresolved', async () => {
    fake.queue = queue(anchor + 1_000);
    fake.queue.entries.push({ id: 'later', request: { intent: { type: 'check', nodeId: 'step-2' }, version: 0 }, projection: {} });
    fake.receipt = { id: 'first', status: 'applied', httpStatus: null, result: null };
    firstEntry().appliedSince = anchor + 1000;
    fake.planFails = true;
    await replay(anchor + 90_000);
    expect(fake.queue?.entries.map((e) => e.id)).toEqual(['first','later']);
    expect(fake.replays).toBe(0);
    expect(fake.planCalls).toBe(1);
  });
});
