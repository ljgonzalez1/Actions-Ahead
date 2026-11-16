import './offline/env.ts';
import { AUTO_REPLAY_MAX_S, SECOND_MS } from '@plan/config';
import type { EditOp } from '@plan/core/edit';
import { IDBFactory } from 'fake-indexeddb';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT, FakeServer, OTHER, PLAN_UID, STEP_A, STEP_B, STEP_C } from './offline/fakeServer.ts';

/**
 * REQ_OFFLINE_QUEUE, REQ_OFFLINE_SYNC, REQ_OFFLINE_CONFLICT and the table at the end of
 * section 3, against a fake API with the real contract (the real one: backend/test/offline.test.ts):
 * the queue is written before it shows, survives a reload, is sent in order with the six-hour rule
 * decided by the server's clock, never applies a command twice, stops at the first conflict and ends
 * atomically with the confirmed copy.
 */

const { getState, update, initialOffline } = await import('../src/app/store.ts');
const { api } = await import('../src/app/api.ts');
const { applySnapshot, confirmedPlan, forgetPlan } = await import('../src/app/plan.ts');
const { activateDevice, ensureInstallation, registerDevice, resetDeviceForTests } = await import('../src/app/device.ts');
const queue = await import('../src/app/offline/queue.ts');
const { reconcileQueue, refreshAnchor, resendOnCurrent, resetReplayForTests } = await import('../src/app/offline/replay.ts');
const { submitEdit, submitIntent, resetCommandsForTests } = await import('../src/app/offline/commands.ts');
const { readAnchor } = await import('../src/app/offline/anchor.ts');
const { resetSnapshotForTests, startPersisting, flushSnapshot } = await import('../src/app/offline/snapshot.ts');
const { installVault, vault, scopeKey, MemoryVault } = await import('../src/app/offline/vault.ts');
const { whenNoChangesInFlight } = await import('../src/app/ops.ts');

let server: FakeServer;
const user = (u = ACCOUNT) => ({ id: u.id, uid: u.uid, username: u.username, role: 'user' as const, locale: 'es_CL' as const, profile: {} as never, profileIncomplete: false, apiAccess: false, prefs: {} });
const edit = (uid: string, set: Record<string, unknown>): EditOp[] => [{ op: 'step.update', uid, set } as EditOp];
const HOUR = 3_600_000;

async function resetAll(): Promise<void> {
  resetReplayForTests();
  resetCommandsForTests();
  queue.resetQueueForTests();
  resetSnapshotForTests();
  resetDeviceForTests();
  forgetPlan();
  (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  installVault(null);
  localStorage.clear();
  update({ session: null, conn: 'live', meta: null, data: null, nodes: {}, head: null, offline: initialOffline() });
}

/** A connected start, as session.ts does it (the device, the plan, the queue, the copy, the anchor) */
async function connect(u = ACCOUNT): Promise<string> {
  server.user = u;
  update({ session: user(u), conn: 'live', offline: { ...initialOffline(), source: 'server', copyAt: new Date(server.now).toISOString() } });
  const reg = await registerDevice(u.uid);
  const plan = await api.plan();
  await queue.openQueue({ accountUid: u.uid, planUid: PLAN_UID, deviceUuid: reg.uuid });
  applySnapshot(plan);
  startPersisting({ installation: await ensureInstallation(), session: user(u), config: null, epoch: reg.epoch });
  await refreshAnchor();
  return reg.uuid;
}

function goOffline(): void {
  server.offline = true;
  update({ conn: 'offline' });
}

function goOnline(): void {
  server.offline = false;
  update({ conn: 'live' });
}

const sent = () => server.requests.filter((r) => r === 'POST /api/plan/edit' || r === 'POST /api/state/intent').length;
const titleOnScreen = (uid: string) =>
  getState()
    .data?.document.lines.flatMap((l) => l.steps)
    .find((s) => s.uid === uid)?.title;

beforeEach(async () => {
  await resetAll();
  server = new FakeServer();
  vi.stubGlobal('fetch', server.fetch);
});
afterAll(() => vi.unstubAllGlobals());

describe('REQ_OFFLINE_QUEUE · saving changes offline', () => {
  it('writes the command to the device BEFORE showing it, with every field of its scope', async () => {
    const device = await connect();
    goOffline();
    const r = await submitEdit(edit(STEP_A, { title: 'Buy white paint' }), { size: 'minor' });
    expect(r.kind).toBe('queued');
    const stored = await (await vault()).listQueue(scopeKey(ACCOUNT.uid, PLAN_UID));
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ accountUid: ACCOUNT.uid, planUid: PLAN_UID, deviceUuid: device, targets: [STEP_A], baseRev: 1, baseEpoch: server.epoch, commandVersion: 1, order: 1, status: 'pending', uncertain: false });
    expect(stored[0]?.opId).toMatch(/^[0-9a-f]{32}$/);
    // Drawn as a local change on top of the confirmed copy (which stays as the server confirmed it)
    expect(titleOnScreen(STEP_A)).toBe('Buy white paint');
    expect(getState().offline.localUids[STEP_A]).toBe(true);
    expect(getState().offline.pending).toBe(1);
    expect(confirmedPlan()?.response.document.lines[0]?.steps[0]?.title).toBe('Buy paint');
    expect(sent()).toBe(0);
  });

  it('a full device: nothing shows as pending and the form keeps the draft (QueueError)', async () => {
    await connect();
    const full = new MemoryVault();
    full.failWrites = 'quota';
    installVault(full);
    goOffline();
    await expect(submitEdit(edit(STEP_A, { title: 'Does not fit' }), { size: 'minor' })).rejects.toMatchObject({ name: 'QueueError', reason: 'quota' });
    expect(getState().offline.pending).toBe(0);
    expect(titleOnScreen(STEP_A)).toBe('Buy paint');
  });

  it('what cannot be checked with the copy needs the connection (moving, deleting, renaming keys)', async () => {
    await connect();
    goOffline();
    await expect(submitEdit([{ op: 'step.delete', uid: STEP_C }], { size: 'minor' })).rejects.toMatchObject({ extra: { detail: 'needs-connection' } });
    await expect(submitEdit(edit(STEP_C, { id: 'OTRO' }), { size: 'minor' })).rejects.toMatchObject({ extra: { detail: 'needs-connection' } });
    expect(getState().offline.pending).toBe(0);
  });

  it('a change the rules refuse locally is not queued', async () => {
    await connect();
    goOffline();
    await expect(submitEdit(edit(STEP_B, { requires: 'NOT_THERE' }), { size: 'minor' })).rejects.toMatchObject({ name: 'QueueError', reason: 'invalid' });
  });

  it('survives a reload: the queue is read again from IndexedDB, in order, and nothing shows as confirmed', async () => {
    const device = await connect();
    goOffline();
    await submitEdit(edit(STEP_A, { title: 'One' }), { size: 'minor' });
    await submitEdit(edit(STEP_A, { title: 'Two' }), { size: 'minor' });
    // «Reload»: the memory of the page is lost, the database stays
    queue.resetQueueForTests();
    forgetPlan();
    await queue.openQueue({ accountUid: ACCOUNT.uid, planUid: PLAN_UID, deviceUuid: device });
    expect(queue.queueEntries().map((e) => e.order)).toEqual([1, 2]);
    expect(queue.queueEntries().map((e) => (e.command.kind === 'edit' ? (e.command.ops[0] as { set: { title: string } }).set.title : ''))).toEqual(['One', 'Two']);
    // A new command after the reload goes after them
    applySnapshot(server.snapshot());
    await submitEdit(edit(STEP_C, { title: 'Three' }), { size: 'minor' });
    expect(queue.queueEntries().map((e) => e.order)).toEqual([1, 2, 3]);
    expect(titleOnScreen(STEP_A)).toBe('Two');
  });
});

describe('REQ_OFFLINE_SYNC · the six-hour rule (server clock)', () => {
  const offlineFor = async (ms: number) => {
    await connect();
    goOffline();
    await submitEdit(edit(STEP_A, { title: 'Edited offline' }), { size: 'minor' });
    server.now += ms;
    goOnline();
    return reconcileQueue();
  };

  it('5 h 59 min 59 s: sent in order and confirmed', async () => {
    expect(await offlineFor((AUTO_REPLAY_MAX_S - 1) * SECOND_MS)).toBe('done');
    expect(server.titleOf(STEP_A)).toBe('Edited offline');
    expect(queue.queueEntries()).toHaveLength(0);
  });

  it('exactly 6 h: still sent', async () => {
    expect(await offlineFor(AUTO_REPLAY_MAX_S * SECOND_MS)).toBe('done');
    expect(server.titleOf(STEP_A)).toBe('Edited offline');
  });

  it('6 h and 1 s: no automatic replay, the queue goes to review (the copy and the local view stay)', async () => {
    expect(await offlineFor((AUTO_REPLAY_MAX_S + 1) * SECOND_MS)).toBe('review');
    expect(sent()).toBe(0);
    expect(server.titleOf(STEP_A)).toBe('Buy paint');
    expect(queue.queueEntries()[0]).toMatchObject({ status: 'review', review: 'stale' });
    expect(getState().offline).toMatchObject({ queue: 'review', review: 'stale', reviewElapsedMs: (AUTO_REPLAY_MAX_S + 1) * SECOND_MS });
    expect(titleOnScreen(STEP_A)).toBe('Edited offline');
  });

  it('a missing anchor: review', async () => {
    await connect();
    await (await vault()).commit({});
    const sc = queue.activeScope();
    if (!sc) throw new Error('no scope');
    // The device lost its anchor (cleared data of that store)
    const v = await vault();
    const a = await v.readAnchor(scopeKey(sc.accountUid, sc.planUid));
    if (a) await v.writeAnchor({ ...a, token: 'garbage', episode: null });
    goOffline();
    await submitEdit(edit(STEP_A, { title: 'x' }), { size: 'minor' });
    goOnline();
    expect(await reconcileQueue()).toBe('review');
    expect(queue.queueEntries()[0]?.review).toBe('invalid-anchor');
    expect(sent()).toBe(0);
  });

  it('a restore on the server (another epoch): review, nothing written', async () => {
    await connect();
    goOffline();
    await submitEdit(edit(STEP_A, { title: 'x' }), { size: 'minor' });
    server.epoch = 'f'.repeat(32);
    goOnline();
    expect(await reconcileQueue()).toBe('review');
    expect(queue.queueEntries()[0]?.review).toBe('epoch');
    expect(server.titleOf(STEP_A)).toBe('Buy paint');
  });

  it('the phone clock, its zone or its sleep do not decide: only the anchor and the server time do', async () => {
    await connect();
    goOffline();
    await submitEdit(edit(STEP_A, { title: 'Altered clock' }), { size: 'minor' });
    // The phone thinks a week passed (or went back): irrelevant; the server says 2 h
    vi.useFakeTimers({ now: Date.now() + 7 * 24 * HOUR, toFake: ['Date'] });
    server.now += 2 * HOUR;
    goOnline();
    expect(await reconcileQueue()).toBe('done');
    vi.useRealTimers();
    expect(server.titleOf(STEP_A)).toBe('Altered clock');
  });

  it('the episode starts at the last confirmed anchor: a later ping or a brief reconnection never moves it', async () => {
    await connect();
    const sc = queue.activeScope();
    if (!sc) throw new Error('no scope');
    goOffline();
    await submitEdit(edit(STEP_A, { title: 'x' }), { size: 'minor' });
    const frozen = (await readAnchor(sc))?.episode;
    expect(frozen?.serverTime).toBe(new Date(server.now).toISOString());
    // A brief reconnection: refreshing the anchor is refused while something waits
    server.now += HOUR;
    goOnline();
    await refreshAnchor();
    expect((await readAnchor(sc))?.episode).toEqual(frozen);
    // 5 h later (6 h from the frozen start): still eligible because the start did not move… exactly
    server.now += 5 * HOUR;
    expect(await reconcileQueue()).toBe('done');
    // Reconciled: a new confirmed point, no episode
    const after = await readAnchor(sc);
    expect(after?.episode).toBeNull();
    expect(after?.serverTime).toBe(new Date(server.now).toISOString());
  });
});

describe('REQ_OFFLINE_SYNC · order, one application, atomic end', () => {
  it('two successive edits of the same step are applied in order (the second on the revision of the first)', async () => {
    await connect();
    goOffline();
    await submitEdit(edit(STEP_A, { title: 'First' }), { size: 'minor' });
    await submitEdit(edit(STEP_A, { title: 'Second' }), { size: 'minor' });
    goOnline();
    expect(await reconcileQueue()).toBe('done');
    expect(server.titleOf(STEP_A)).toBe('Second');
    expect(server.rev).toBe(3);
    // The confirmed copy kept on the device matches the server's revision
    await flushSnapshot();
    const rec = await (await vault()).readSnapshot(scopeKey(ACCOUNT.uid, PLAN_UID));
    expect(rec?.plan.rev).toBe(3);
    expect(rec?.plan.document.lines[0]?.steps[0]?.title).toBe('Second');
    expect(getState().offline.localUids[STEP_A]).toBeUndefined();
  });

  it('progress made offline on the same step twice: the second continues from the version of the first', async () => {
    await connect();
    goOffline();
    await submitIntent({ version: 0, intent: { type: 'check', nodeId: STEP_A } });
    expect(getState().nodes[STEP_A]?.checked).toBe(true);
    await submitIntent({ version: 0, intent: { type: 'uncheck', nodeId: STEP_A } });
    goOnline();
    expect(await reconcileQueue()).toBe('done');
    expect(server.nodes[STEP_A]).toMatchObject({ checked: false, version: 2 });
  });

  it('a lost answer after the commit: the receipt says it was applied; it is never sent twice', async () => {
    await connect();
    goOffline();
    const q = await submitEdit(edit(STEP_C, { title: 'Only once' }), { size: 'minor' });
    if (q.kind !== 'queued') throw new Error('not queued');
    server.cutAfterCommit.add(q.entry.opId);
    goOnline();
    expect(await reconcileQueue()).toBe('waiting');
    expect(queue.queueEntries()[0]).toMatchObject({ uncertain: true });
    // The page reloads before removing it: the next run asks the receipt first
    expect(await reconcileQueue()).toBe('done');
    expect(server.applied.get(q.entry.opId)).toBe(1);
    expect(server.rev).toBe(2);
    expect(server.requests.filter((r) => r.startsWith('GET /api/ops/'))).toHaveLength(1);
    expect(queue.queueEntries()).toHaveLength(0);
  });

  it('two tabs reconnect at once: one sender (the other finds the lock taken), one application', async () => {
    await connect();
    goOffline();
    await submitEdit(edit(STEP_A, { title: 'Two tabs' }), { size: 'minor' });
    goOnline();
    const v = await vault();
    // Another tab holds the lease of this scope
    expect(await v.lease(`action-plan:replay:${scopeKey(ACCOUNT.uid, PLAN_UID)}`, 'other-tab', 60_000, Date.now())).toBe(true);
    expect(await reconcileQueue()).toBe('elsewhere');
    expect(sent()).toBe(0);
    await v.release(`action-plan:replay:${scopeKey(ACCOUNT.uid, PLAN_UID)}`, 'other-tab');
    expect(await reconcileQueue()).toBe('done');
    expect(server.rev).toBe(2);
  });

  it('a connected change in flight goes first; the queue reads the resulting revision before sending', async () => {
    await connect();
    goOffline();
    await submitEdit(edit(STEP_A, { title: 'Offline' }), { size: 'minor' });
    goOnline();
    // A connected change of another step starts first
    const connected = submitEdit(edit(STEP_C, { title: 'Connected' }), { size: 'minor' });
    const replay = reconcileQueue();
    await connected;
    await whenNoChangesInFlight();
    expect(await replay).toBe('done');
    const order = server.log.filter((e) => e.kind === 'plan').map((e) => (e.kind === 'plan' ? (e.ops![0] as { uid: string }).uid : ''));
    expect(order).toEqual([STEP_C, STEP_A]);
    expect(server.titleOf(STEP_A)).toBe('Offline');
    expect(server.titleOf(STEP_C)).toBe('Connected');
  });
});

describe('REQ_OFFLINE_CONFLICT · the first conflict stops the queue', () => {
  it('the same step changed on another device: conflict shown (base, local, server), the rest waits in order', async () => {
    await connect();
    goOffline();
    await submitEdit(edit(STEP_A, { title: 'My title' }), { size: 'minor' });
    await submitEdit(edit(STEP_C, { title: 'After' }), { size: 'minor' });
    server.editElsewhere(edit(STEP_A, { title: 'Title from another device' }));
    goOnline();
    expect(await reconcileQueue()).toBe('conflict');
    const [first, second] = queue.queueEntries();
    expect(first?.status).toBe('conflict');
    expect(first?.conflict).toMatchObject({ code: 'plan-conflict', base: { [`${STEP_A}.title`]: 'Buy paint' }, local: { [`${STEP_A}.title`]: 'My title' }, server: { [`${STEP_A}.title`]: 'Title from another device' } });
    expect(second?.status).toBe('pending');
    expect(server.titleOf(STEP_A)).toBe('Title from another device');
    expect(server.titleOf(STEP_C)).toBe('Clean');
    expect(getState().offline.queue).toBe('conflict');
    // Nothing goes past the conflict until the person decides
    expect(await reconcileQueue()).toBe('conflict');
    // Applied on the current version (a new command, approved), then the rest follows
    expect(await resendOnCurrent(first?.opId ?? '')).toBe('queued');
    await new Promise((r) => setTimeout(r, 0));
    expect(await reconcileQueue()).toBe('done');
    expect(server.titleOf(STEP_A)).toBe('My title');
    expect(server.titleOf(STEP_C)).toBe('After');
  });

  it('a step deleted on the server: conflict, discarding it lets the queue go on', async () => {
    await connect();
    goOffline();
    await submitEdit(edit(STEP_C, { title: 'Edited' }), { size: 'minor' });
    await submitEdit(edit(STEP_A, { title: 'Continues' }), { size: 'minor' });
    server.editElsewhere([{ op: 'step.delete', uid: STEP_C }]);
    goOnline();
    expect(await reconcileQueue()).toBe('conflict');
    const first = queue.queueEntries()[0];
    expect(first?.conflict?.code).toBe('plan-conflict');
    await queue.discardEntries([first?.opId ?? '']);
    expect(await reconcileQueue()).toBe('done');
    expect(server.titleOf(STEP_A)).toBe('Continues');
  });

  it('progress of a step changed elsewhere: state conflict, not overwritten', async () => {
    await connect();
    goOffline();
    await submitIntent({ version: 0, intent: { type: 'check', nodeId: STEP_C } });
    server.intentElsewhere({ type: 'check', nodeId: STEP_C });
    goOnline();
    expect(await reconcileQueue()).toBe('conflict');
    expect(queue.queueEntries()[0]?.conflict?.code).toBe('state-conflict');
    expect(server.nodes[STEP_C]?.version).toBe(1);
  });

  it('the conflict survives a reload (it is stored), and the rest of the app stays usable', async () => {
    const device = await connect();
    goOffline();
    await submitEdit(edit(STEP_A, { title: 'Clashes' }), { size: 'minor' });
    server.editElsewhere(edit(STEP_A, { title: 'Other' }));
    goOnline();
    expect(await reconcileQueue()).toBe('conflict');
    queue.resetQueueForTests();
    await queue.openQueue({ accountUid: ACCOUNT.uid, planUid: PLAN_UID, deviceUuid: device });
    applySnapshot(server.snapshot());
    expect(queue.queueEntries()[0]?.status).toBe('conflict');
    expect(getState().offline.queue).toBe('conflict');
    // A connected change of another step still works
    const r = await submitEdit(edit(STEP_C, { title: 'Connected' }), { size: 'minor' });
    expect(r.kind).toBe('sent');
  });
});

describe('isolation: a copy of another account', () => {
  it('a queue of another account is never sent by this session (account mismatch → review)', async () => {
    await connect(ACCOUNT);
    goOffline();
    await submitEdit(edit(STEP_A, { title: 'From Ana' }), { size: 'minor' });
    // The server now has another session (Bea) on this profile
    server.user = OTHER;
    const device = (await activateDevice(ACCOUNT.uid)) as string;
    server.devices.set(device, OTHER.uid);
    goOnline();
    const r = await reconcileQueue();
    expect(['review', 'waiting']).toContain(r);
    expect(sent()).toBe(0);
    expect(server.titleOf(STEP_A)).toBe('Buy paint');
  });
  it('a run belongs to its scope: signing out in the middle stops it before the next command', async () => {
    await connect(ACCOUNT);
    goOffline();
    await submitEdit(edit(STEP_A, { title: 'First' }), { size: 'minor' });
    await submitEdit(edit(STEP_C, { title: 'Second' }), { size: 'minor' });
    goOnline();
    const real = server.fetch;
    let closed = false;
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const res = await real(input, init);
      // The answer of the first command arrives after the person signed out (the queue closed)
      if (!closed && String(input).endsWith('/api/plan/edit')) {
        closed = true;
        queue.closeQueue();
      }
      return res;
    });
    expect(await reconcileQueue()).toBe('offline');
    expect(sent()).toBe(1);
    expect(server.titleOf(STEP_A)).toBe('First');
    expect(server.titleOf(STEP_C)).toBe('Clean');
    // Both stay on the device for their own account and plan: the first as sent (its receipt settles it), the second untouched
    const stored = await (await vault()).listQueue(scopeKey(ACCOUNT.uid, PLAN_UID));
    expect(stored.map((e) => [e.order, e.status, e.uncertain])).toEqual([
      [1, 'sending', true],
      [2, 'pending', false],
    ]);
  });
});

describe('isolation: a late answer never crosses into another account (REQ_OFFLINE_SYNC)', () => {
  /**
   * Holds the answer of the first command until released: the server's own answer (it committed the
   * command already), or the error given (nothing was committed)
   */
  function holdFirstAnswer(answer?: () => Response) {
    const real = server.fetch;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const state = { held: false };
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      if (!state.held && String(input).endsWith('/api/plan/edit')) {
        state.held = true;
        const res = answer ? answer() : await real(input, init);
        await gate;
        return res;
      }
      return real(input, init);
    });
    return { state, release: () => release(), restore: () => vi.stubGlobal('fetch', server.fetch) };
  }

  /** The device signs out of Ana and Bea signs in, with her own plan, view and a change waiting */
  async function switchToBea(): Promise<void> {
    queue.closeQueue();
    forgetPlan();
    server.signInAs(OTHER);
    await connect(OTHER);
    goOffline();
    await submitEdit(edit(STEP_C, { title: 'Bea is waiting' }), { size: 'minor' });
    server.offline = false;
  }

  async function beaState() {
    const v = await vault();
    return {
      rev: getState().meta?.rev,
      head: getState().head,
      titleA: titleOnScreen(STEP_A),
      titleC: titleOnScreen(STEP_C),
      nodes: JSON.stringify(confirmedPlan()?.response.nodes ?? {}),
      queue: (await v.listQueue(scopeKey(OTHER.uid, PLAN_UID))).map((e) => [e.opId, e.status, e.uncertain, e.order]),
      mirror: queue.queueEntries().map((e) => [e.opId, e.status]),
      snapshot: JSON.stringify((await v.readSnapshot(scopeKey(OTHER.uid, PLAN_UID)))?.plan ?? null),
      review: getState().offline.queue,
    };
  }

  it('a success of Ana that arrives after Bea opened leaves Bea untouched; Ana recovers it by its receipt (never sent twice)', async () => {
    await connect(ACCOUNT);
    goOffline();
    await submitEdit(edit(STEP_A, { title: 'Ana painted it' }), { size: 'minor' });
    goOnline();
    const anaOp = queue.queueEntries()[0]?.opId as string;
    const hold = holdFirstAnswer();
    const running = reconcileQueue();
    await vi.waitFor(() => expect(hold.state.held).toBe(true));
    await switchToBea();
    await flushSnapshot();
    const before = await beaState();
    expect(before.titleA).toBe('Buy paint');
    hold.release();
    expect(await running).toBe('offline');
    await whenNoChangesInFlight();
    expect(await beaState()).toEqual(before);
    // Ana's command stays in Ana's scope as sent, waiting for its receipt
    const anaStored = await (await vault()).listQueue(scopeKey(ACCOUNT.uid, PLAN_UID));
    expect(anaStored.map((e) => [e.opId, e.status, e.uncertain])).toEqual([[anaOp, 'sending', true]]);
    hold.restore();
    // Ana signs in again here: the receipt says it was done; it is not sent again
    const edits = () => server.requests.filter((r) => r === 'POST /api/plan/edit').length;
    const editsBefore = edits();
    queue.closeQueue();
    forgetPlan();
    server.signInAs(ACCOUNT);
    await connect(ACCOUNT);
    expect(await reconcileQueue()).toBe('done');
    expect(edits()).toBe(editsBefore);
    expect(server.applied.get(anaOp)).toBe(1);
    expect(server.requests).toContain(`GET /api/ops/${anaOp}`);
    expect(titleOnScreen(STEP_A)).toBe('Ana painted it');
    expect(await (await vault()).listQueue(scopeKey(ACCOUNT.uid, PLAN_UID))).toEqual([]);
  });

  it('an error of Ana that arrives after Bea opened never marks the queue of Bea for review', async () => {
    await connect(ACCOUNT);
    goOffline();
    await submitEdit(edit(STEP_A, { title: 'Ana again' }), { size: 'minor' });
    goOnline();
    // The data of the server was replaced meanwhile: Ana's command is answered «epoch-mismatch»
    const hold = holdFirstAnswer(() => new Response(JSON.stringify({ error: { code: 'epoch-mismatch', message: 'The data was restored' } }), { status: 409, headers: { 'content-type': 'application/json' } }));
    const running = reconcileQueue();
    await vi.waitFor(() => expect(hold.state.held).toBe(true));
    await switchToBea();
    await flushSnapshot();
    const before = await beaState();
    hold.release();
    expect(await running).toBe('offline');
    expect(await beaState()).toEqual(before);
    expect(getState().offline.queue).not.toBe('review');
    hold.restore();
  });

  it('a conflict of Ana that arrives after Bea opened is not shown to Bea', async () => {
    await connect(ACCOUNT);
    goOffline();
    await submitEdit(edit(STEP_A, { title: 'Ana offline' }), { size: 'minor' });
    // Someone changed the same step on another device meanwhile: the command will be refused
    server.editElsewhere(edit(STEP_A, { title: 'Changed elsewhere' }));
    goOnline();
    const hold = holdFirstAnswer();
    const running = reconcileQueue();
    await vi.waitFor(() => expect(hold.state.held).toBe(true));
    await switchToBea();
    await flushSnapshot();
    const before = await beaState();
    hold.release();
    expect(await running).toBe('offline');
    expect(await beaState()).toEqual(before);
    expect(getState().offline.queue).not.toBe('conflict');
    hold.restore();
  });
});
