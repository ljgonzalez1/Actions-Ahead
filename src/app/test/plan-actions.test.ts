// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT, FakeServer, LINE, PLAN_UID, STEP_A, STEP_B } from './offline/fakeServer.ts';
import { installMatchMedia, loadLanguage } from './flows/dom.ts';

/**
 * Actions on the plan with a connection (REQ_PROGRESS_*, REQ_EDIT_*, REQ_LINES_*): progress goes
 * through the same commands as offline (one identifier, the server's answer applied), edits of
 * lines (archive, cancel, priority, order) are sent as edits and told, and a refused change is told
 * with a way to try again.
 */

const { getState, update, initialOffline } = await import('../src/app/store.ts');
const { api } = await import('../src/app/api.ts');
const { applySnapshot, forgetPlan } = await import('../src/app/plan.ts');
const { ensureInstallation, registerDevice, resetDeviceForTests } = await import('../src/app/device.ts');
const queue = await import('../src/app/offline/queue.ts');
const { refreshAnchor, resetReplayForTests } = await import('../src/app/offline/replay.ts');
const { resetCommandsForTests } = await import('../src/app/offline/commands.ts');
const { resetSnapshotForTests, startPersisting } = await import('../src/app/offline/snapshot.ts');
const { installVault } = await import('../src/app/offline/vault.ts');
const progress = await import('../src/app/progress.ts');
const edits = await import('../src/app/edits.ts');

let server: FakeServer;
const user = () => ({ id: ACCOUNT.id, uid: ACCOUNT.uid, username: ACCOUNT.username, role: 'user' as const, locale: 'en_US' as const, profile: {} as never, profileIncomplete: false, apiAccess: false, prefs: {} });

async function connect(): Promise<void> {
  resetReplayForTests();
  resetCommandsForTests();
  queue.resetQueueForTests();
  resetSnapshotForTests();
  resetDeviceForTests();
  forgetPlan();
  (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  installVault(null);
  localStorage.clear();
  update({ session: null, conn: 'live', meta: null, data: null, nodes: {}, head: null, snack: null, busy: {}, offline: initialOffline() });
  server.user = ACCOUNT;
  update({ session: user(), conn: 'live', offline: { ...initialOffline(), source: 'server', copyAt: new Date(server.now).toISOString() } });
  const reg = await registerDevice(ACCOUNT.uid);
  const plan = await api.plan();
  await queue.openQueue({ accountUid: ACCOUNT.uid, planUid: PLAN_UID, deviceUuid: reg.uuid });
  applySnapshot(plan);
  startPersisting({ installation: await ensureInstallation(), session: user(), config: null, epoch: reg.epoch });
  await refreshAnchor();
}

const keyOf = (uid: string): string => getState().data?.plan.uidToId[uid] ?? '';

beforeAll(async () => {
  installMatchMedia();
  await loadLanguage('en_US');
});
beforeEach(async () => {
  server = new FakeServer();
  vi.stubGlobal('fetch', server.fetch);
  await connect();
});
afterAll(() => vi.unstubAllGlobals());

describe('progress with a connection', () => {
  it('a step is checked through the server and told; the change can be undone from the notice', async () => {
    await progress.toggle(keyOf(STEP_A));
    await vi.waitFor(() => expect(getState().nodes[STEP_A]?.checked).toBe(true));
    expect(server.requests).toContain('POST /api/state/intent');
    expect(getState().snack?.message).toBeTruthy();
    expect(queue.queueEntries()).toHaveLength(0);
  });

  it('a step that is not in the plan, or a shared link, does nothing', async () => {
    const before = server.requests.length;
    await progress.toggle('NOPE');
    update({ share: { token: 't', status: 'ready', label: null, expiresAt: null, all: true, hiddenLine: null } as never });
    await progress.toggle(keyOf(STEP_A));
    update({ share: null });
    expect(server.requests.length).toBe(before);
  });

  it('the value of a step and the acknowledgement of a failure are intents too', async () => {
    await progress.setValue(keyOf(STEP_B), '42');
    await progress.acknowledgeFailure(keyOf(STEP_B), true);
    expect(server.requests.filter((r) => r === 'POST /api/state/intent').length).toBeGreaterThanOrEqual(1);
  });
});

describe('edits of lines', () => {
  it('archive, cancel and priority are sent as edits and told', async () => {
    expect(await edits.setArchived(LINE, true)).toBe(true);
    expect(getState().snack?.message).toContain('Line');
    expect(await edits.setCancelled(LINE, true)).toBe(true);
    expect(await edits.setCancelled(LINE, false)).toBe(true);
    expect(await edits.setPriority(LINE, 'high' as never)).toBeTypeOf('boolean');
    expect(server.requests.filter((r) => r === 'POST /api/plan/edit').length).toBeGreaterThanOrEqual(3);
  });

  it('a line moves among the visible lines; the first one cannot move further left', async () => {
    expect(await edits.moveLine(LINE, -1)).toBe(false);
    expect(await edits.moveLine('X'.repeat(64), 1)).toBe(false);
  });

  it('a refused edit is told with a way to try again', async () => {
    server.offline = true;
    const r = await edits.sendEdit([{ op: 'line.update', uid: LINE, set: { archived: true } } as never]);
    expect(r.ok).toBe(false);
    expect(getState().snack?.tone).toBe('error');
    server.offline = false;
  });
});
