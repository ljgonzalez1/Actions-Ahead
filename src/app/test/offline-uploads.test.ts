// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { ATTACHMENT_KINDS } from '@plan/config';
import { File as NodeFile } from 'node:buffer';
import { IDBFactory } from 'fake-indexeddb';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT, FakeServer, LINE, PLAN_UID, STEP_A, STEP_B } from './offline/fakeServer.ts';

/**
 * REQ_OFFLINE_QUEUE for files: a photo or a document added to a step or a line offline is kept on
 * the device (the file itself) and uploaded in order with the other changes when the connection is
 * back — once, with its own identifier — and the server's refusals (the step deleted, no room) stop
 * the queue as a conflict the person resolves.
 */

const { getState, update, initialOffline } = await import('../src/app/store.ts');
const { api } = await import('../src/app/api.ts');
const { applySnapshot, forgetPlan } = await import('../src/app/plan.ts');
const { ensureInstallation, registerDevice, resetDeviceForTests } = await import('../src/app/device.ts');
const queue = await import('../src/app/offline/queue.ts');
const { reconcileQueue, refreshAnchor, resetReplayForTests } = await import('../src/app/offline/replay.ts');
const { resetCommandsForTests } = await import('../src/app/offline/commands.ts');
const { resetSnapshotForTests, startPersisting } = await import('../src/app/offline/snapshot.ts');
const { installVault, vault, scopeKey } = await import('../src/app/offline/vault.ts');
const { addFiles, roomFor } = await import('../src/app/files.ts');
const { describeEntry, queueAsDraft } = await import('../src/views/offline/pending.ts');
const { loadLanguage } = await import('./flows/dom.ts');

let server: FakeServer;
const user = () => ({ id: ACCOUNT.id, uid: ACCOUNT.uid, username: ACCOUNT.username, role: 'user' as const, locale: 'en_US' as const, profile: {} as never, profileIncomplete: false, apiAccess: false, prefs: {} });
/** A PDF as the browser gives it (Node's File: the fake IndexedDB keeps it as a browser keeps a Blob) */
const pdf = (name: string, bytes = 1200) => new NodeFile([new Uint8Array(bytes).fill(37)], name, { type: 'application/pdf' }) as unknown as File;
const uploadsSent = () => server.requests.filter((r) => /^POST \/api\/(steps|lines)\/[^/]+\/attachments$/.test(r)).length;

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
  update({ session: null, conn: 'live', meta: null, data: null, nodes: {}, head: null, attachments: [], storage: null, snack: null, offline: initialOffline() });
}

async function connect(): Promise<void> {
  server.user = ACCOUNT;
  update({ session: user(), conn: 'live', offline: { ...initialOffline(), source: 'server', copyAt: new Date(server.now).toISOString() } });
  const reg = await registerDevice(ACCOUNT.uid);
  const plan = await api.plan();
  await queue.openQueue({ accountUid: ACCOUNT.uid, planUid: PLAN_UID, deviceUuid: reg.uuid });
  applySnapshot(plan);
  startPersisting({ installation: await ensureInstallation(), session: user(), config: null, epoch: reg.epoch });
  await refreshAnchor();
}

function goOffline(): void {
  server.offline = true;
  update({ conn: 'offline' });
}

function goOnline(): void {
  server.offline = false;
  update({ conn: 'live' });
}

beforeAll(async () => {
  await loadLanguage('en_US');
});

beforeEach(async () => {
  await resetAll();
  server = new FakeServer();
  vi.stubGlobal('fetch', server.fetch);
});
afterAll(() => vi.unstubAllGlobals());

describe('files added offline', () => {
  it('are kept on the device (the file itself) before they show as pending, and nothing is sent', async () => {
    await connect();
    goOffline();
    await addFiles(STEP_A, 'step', [pdf('invoice.pdf')]);
    const stored = await (await vault()).listQueue(scopeKey(ACCOUNT.uid, PLAN_UID));
    expect(stored).toHaveLength(1);
    const cmd = stored[0]?.command;
    expect(cmd).toMatchObject({ kind: 'upload', ownerKind: 'step', owner: STEP_A, name: 'invoice.pdf', fileKind: 'pdf', size: 1200 });
    expect(cmd?.kind === 'upload' ? cmd.file.size : 0).toBe(1200);
    expect(stored[0]?.targets).toEqual([STEP_A]);
    expect(queue.pendingUploads(STEP_A).map((u) => u.name)).toEqual(['invoice.pdf']);
    expect(getState().offline.localUids[STEP_A]).toBe(true);
    expect(getState().offline.pending).toBe(1);
    expect(getState().snack?.message).toContain('invoice.pdf');
    expect(uploadsSent()).toBe(0);
  });

  it('are uploaded in order when the connection is back, once, with their identifiers', async () => {
    await connect();
    goOffline();
    await addFiles(STEP_A, 'step', [pdf('one.pdf', 10), pdf('two.pdf', 20)]);
    await addFiles(LINE, 'line', [pdf('line.pdf', 30)]);
    const ids = queue.queueEntries().map((e) => e.opId);
    goOnline();
    await reconcileQueue();
    expect(server.uploads.map((u) => [u.name, u.bytes])).toEqual([
      ['one.pdf', 10],
      ['two.pdf', 20],
      ['line.pdf', 30],
    ]);
    expect(server.uploads.map((u) => u.opId)).toEqual(ids);
    expect(getState().attachments.map((a) => a.name)).toEqual(['one.pdf', 'two.pdf', 'line.pdf']);
    expect(getState().storage?.used).toBe(60);
    expect(queue.queueEntries()).toHaveLength(0);
    expect(queue.pendingUploads(STEP_A)).toEqual([]);
    // Nothing left: asking again sends nothing more
    await reconcileQueue();
    expect(uploadsSent()).toBe(3);
  });

  it('a step deleted on another device meanwhile stops the queue at a conflict (nothing uploaded)', async () => {
    await connect();
    goOffline();
    await addFiles(STEP_B, 'step', [pdf('plan.pdf')]);
    server.editElsewhere([{ op: 'step.delete', uid: STEP_B }]);
    goOnline();
    await reconcileQueue();
    const [entry] = queue.queueEntries();
    expect(entry).toMatchObject({ status: 'conflict', conflict: { code: 'step-not-found', local: { [`${STEP_B}.files`]: '+ plan.pdf' } } });
    expect(getState().offline.queue).toBe('conflict');
    expect(server.uploads).toHaveLength(0);
  });

  it('no room left on the server is a conflict too', async () => {
    await connect();
    server.quota = 100;
    goOffline();
    await addFiles(STEP_A, 'step', [pdf('big.pdf', 500)]);
    goOnline();
    await reconcileQueue();
    expect(queue.queueEntries()[0]).toMatchObject({ status: 'conflict', conflict: { code: 'attachment-quota' } });
  });

  it('the files waiting count toward the room of the step for their kind', async () => {
    await connect();
    goOffline();
    const max = ATTACHMENT_KINDS.pdf.maxPerOwner;
    await addFiles(STEP_A, 'step', Array.from({ length: max }, (_, i) => pdf(`doc${i}.pdf`, 5)));
    expect(roomFor(STEP_A, 'pdf')).toBe(0);
    await addFiles(STEP_A, 'step', [pdf('one-too-many.pdf', 5)]);
    expect(queue.pendingUploads(STEP_A)).toHaveLength(max);
    expect(getState().snack?.tone).toBe('error');
  });

  it('a restore on the server meanwhile sends them to the review (another epoch)', async () => {
    await connect();
    goOffline();
    await addFiles(STEP_A, 'step', [pdf('old.pdf')]);
    server.epoch = 'f'.repeat(32);
    goOnline();
    await reconcileQueue();
    expect(queue.queueEntries()[0]?.status).toBe('review');
    expect(server.uploads).toHaveLength(0);
  });

  it('are described in the list of pending changes, and the draft file names them without their bytes', async () => {
    await connect();
    goOffline();
    await addFiles(STEP_A, 'step', [pdf('photo.pdf', 42)]);
    const i18n = await import('../src/i18n/index.ts');
    const [entry] = queue.queueEntries();
    if (!entry) throw new Error('no entry');
    expect(describeEntry(entry, getState().data?.plan ?? null, i18n.t().areas.offline)).toBe('Add the file «photo.pdf» to «Buy paint»');
    const draft = JSON.parse(queueAsDraft([entry])) as { changes: Array<{ command: Record<string, unknown> }> };
    expect(draft.changes[0]?.command).toEqual({ kind: 'upload', ownerKind: 'step', owner: STEP_A, name: 'photo.pdf', fileKind: 'pdf', size: 42 });
  });

  it('without a copy of the plan it needs the connection (nothing is kept)', async () => {
    update({ session: user(), conn: 'offline' });
    await addFiles(STEP_A, 'step', [pdf('nowhere.pdf')]);
    expect(queue.queueEntries()).toHaveLength(0);
    expect(getState().snack?.tone).toBe('warn');
  });
});
