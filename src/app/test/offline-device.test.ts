import './offline/env.ts';
import { DEVICES } from '@plan/config';
import type { EditOp } from '@plan/core/edit';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ACCOUNT, FakeServer, OTHER, PLAN_UID, STEP_A, STEP_C } from './offline/fakeServer.ts';

/**
 * AP2_DISPOSITIVO_UUID, AP2_DISPOSITIVO_AUTH, AP2_VISTA_DISPOSITIVO, AP2_TABLERO_MOVIL_MEMORIA,
 * AP2_DISPOSITIVOS_QA (the parts a fake browser can show) and the request «Permitir volver a
 * intentar una edición fallida»: the identity of the installation and of each account on it, the
 * view preferences per account + plan + device (never broadcast, versioned, merged between tabs),
 * the fallback of a deleted tab, and a retry that asks the receipt before sending again.
 */

const store = await import('../src/app/store.ts');
const { getState, update, initialOffline } = store;
const device = await import('../src/app/device.ts');
const { useVault } = await import('../src/app/offline/vault.ts');
const { applySnapshot, forgetPlan, setTabs } = await import('../src/app/plan.ts');
const queue = await import('../src/app/offline/queue.ts');
const commands = await import('../src/app/offline/commands.ts');
const { api, setAckTimes } = await import('../src/app/api.ts');
const { setOpTimes } = await import('../src/app/http.ts');

let server: FakeServer;
const TAB_1 = 'T'.repeat(63) + '1';
const TAB_2 = 'T'.repeat(63) + '2';

beforeEach(() => {
  device.resetDeviceForTests();
  queue.resetQueueForTests();
  commands.resetCommandsForTests();
  forgetPlan();
  (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  useVault(null);
  localStorage.clear();
  server = new FakeServer();
  vi.stubGlobal('fetch', server.fetch);
  update({ session: null, conn: 'live', tabs: [], prefs: { ...getState().prefs, tab: null }, offline: initialOffline() });
});

describe('AP2_DISPOSITIVO_UUID · the identity of the installation', () => {
  it('a UUID v4 (crypto.randomUUID, or the same format without a secure context)', () => {
    expect(device.newDeviceUuid()).toMatch(DEVICES.uuidPattern);
    const original = crypto.randomUUID;
    Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      for (let i = 0; i < 50; i++) expect(device.newDeviceUuid()).toMatch(DEVICES.uuidPattern);
    } finally {
      Object.defineProperty(crypto, 'randomUUID', { value: original, configurable: true });
    }
  });

  it('made once and kept across reloads; cleared storage makes a new installation', async () => {
    const first = await device.ensureInstallation();
    device.resetDeviceForTests();
    useVault(null);
    const again = await device.ensureInstallation();
    expect(again.id).toBe(first.id);
    expect(first.id).not.toMatch(/^[A-Za-z0-9]{64}$/);
    // The site's data cleared (IndexedDB and localStorage): a new device
    device.resetDeviceForTests();
    (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
    useVault(null);
    localStorage.clear();
    expect((await device.ensureInstallation()).id).not.toBe(first.id);
  });

  it('each account on the same profile gets its own device UUID (data apart per account)', async () => {
    const a = await device.deviceUuidFor(ACCOUNT.uid);
    const b = await device.deviceUuidFor(OTHER.uid);
    expect(a).not.toBe(b);
    expect(await device.deviceUuidFor(ACCOUNT.uid)).toBe(a);
  });

  it('registers idempotently; a UUID the server says is another account’s is replaced once', async () => {
    const first = await device.registerDevice(ACCOUNT.uid);
    expect((await device.registerDevice(ACCOUNT.uid)).uuid).toBe(first.uuid);
    expect(server.devices.get(first.uuid)).toBe(ACCOUNT.uid);
    // The storage was copied to another profile where Bea signs in with Ana's UUID mapped to her
    device.resetDeviceForTests();
    const ids = JSON.parse(localStorage.getItem('ap:devices') ?? '{}') as Record<string, unknown>;
    localStorage.setItem('ap:devices', JSON.stringify({ ...ids, [OTHER.uid]: { uuid: first.uuid, registered: false } }));
    (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
    useVault(null);
    server.user = OTHER;
    const bea = await device.registerDevice(OTHER.uid);
    expect(bea.uuid).not.toBe(first.uuid);
    expect(server.devices.get(bea.uuid)).toBe(OTHER.uid);
    expect(server.devices.get(first.uuid)).toBe(ACCOUNT.uid);
  });

  it('the start asks for it twice at once (registration and queue): one UUID, the registered one', async () => {
    const [registered, active] = await Promise.all([device.registerDevice(ACCOUNT.uid), device.activateDevice(ACCOUNT.uid)]);
    expect(active).toBe(registered.uuid);
    expect(await device.deviceUuidFor(ACCOUNT.uid)).toBe(registered.uuid);
    expect(server.devices.get(active)).toBe(ACCOUNT.uid);
  });
});

describe('AP2_VISTA_DISPOSITIVO · the view of this device', () => {
  it('starts from the defaults offline, mirrors the tab, view and side bar into the store, and keeps them on the device', async () => {
    update({ tabs: [{ uid: TAB_1, key: 'UNO', name: 'Uno', icon: null, color: null, position: 0 }] });
    await device.activateDevicePrefs(ACCOUNT.uid, PLAN_UID, 'd1', { online: false });
    expect(device.getDevicePref('view')).toBe('diagram');
    expect(device.setDevicePref('view', 'board')).toBe(true);
    expect(device.setDevicePref('tab', TAB_1)).toBe(true);
    expect(getState().device.view).toBe('board');
    expect(getState().prefs.tab).toBe(TAB_1);
    // A bad value is refused (nothing changes)
    expect(device.setDevicePref('view', 'gantt' as never)).toBe(false);
    expect(device.setDevicePref('tab', 'not-a-uid')).toBe(false);
    await device.flushDevicePrefs();
    device.resetDeviceForTests();
    useVault(null);
    await device.activateDevicePrefs(ACCOUNT.uid, PLAN_UID, 'd1', { online: false });
    expect(device.getDevicePref('view')).toBe('board');
    expect(device.getDevicePref('tab')).toBe(TAB_1);
  });

  it('two devices of one account keep different views; changing one never changes the other', async () => {
    const phone = await device.registerDevice(ACCOUNT.uid);
    await device.activateDevicePrefs(ACCOUNT.uid, PLAN_UID, phone.uuid, { online: true });
    device.setDevicePref('view', 'board');
    await device.flushDevicePrefs();
    // The same account on a laptop (another installation, another UUID)
    server.devices.set('22222222-2222-4222-8222-222222222222', ACCOUNT.uid);
    device.resetDeviceForTests();
    await device.activateDevicePrefs(ACCOUNT.uid, PLAN_UID, '22222222-2222-4222-8222-222222222222', { online: true });
    device.setDevicePref('view', 'calendar');
    await device.flushDevicePrefs();
    expect(server.prefs.get(`${phone.uuid}|${PLAN_UID}`)?.data).toMatchObject({ view: 'board' });
    expect(server.prefs.get(`22222222-2222-4222-8222-222222222222|${PLAN_UID}`)?.data).toMatchObject({ view: 'calendar' });
    // A view change is not a change of the plan: nothing in the change log
    expect(server.seq).toBe(0);
  });

  it('changes made offline are sent once the server is reached; a newer record of another tab is merged', async () => {
    const d = await device.registerDevice(ACCOUNT.uid);
    await device.activateDevicePrefs(ACCOUNT.uid, PLAN_UID, d.uuid, { online: false });
    device.setDevicePref('view', 'calendar');
    await device.flushDevicePrefs();
    expect(server.prefs.size).toBe(0);
    // Another tab of the same device saved the board memory meanwhile (version 1)
    server.prefs.set(`${d.uuid}|${PLAN_UID}`, { version: 1, data: { board: { main: { filter: 'done' } } } as never, updatedAt: null });
    await device.syncDevicePrefs();
    const rec = server.prefs.get(`${d.uuid}|${PLAN_UID}`);
    expect(rec?.version).toBe(2);
    expect(rec?.data).toMatchObject({ view: 'calendar', board: { main: { filter: 'done' } } });
  });

  it('AP2_TABLERO_MOVIL_MEMORIA: the board and the Kanban remember their choices per plan tab', async () => {
    await device.activateDevicePrefs(ACCOUNT.uid, PLAN_UID, 'd1', { online: false });
    device.setDevicePrefEntry('board', TAB_1, { filter: 'done' });
    device.setDevicePrefEntry('board', null, { filter: 'all', lane: STEP_A });
    expect(device.getDevicePref('board')).toEqual({ [TAB_1]: { filter: 'done' }, main: { filter: 'all', lane: STEP_A } });
    expect(device.tabKeyOf(null)).toBe('main');
    device.setDevicePrefEntry('board', TAB_1, undefined);
    expect(device.getDevicePref('board')).toEqual({ main: { filter: 'all', lane: STEP_A } });
    device.setDevicePrefEntry('kanban', TAB_1, { column: 'done' });
    expect(device.getDevicePref('kanban')).toEqual({ [TAB_1]: { column: 'done' } });
  });

  it('the open tab disappears (deleted on another device): this device falls back to the main tab', async () => {
    update({
      tabs: [
        { uid: TAB_1, key: 'UNO', name: 'Uno', icon: null, color: null, position: 0 },
        { uid: TAB_2, key: 'DOS', name: 'Dos', icon: null, color: null, position: 1 },
      ],
    });
    await device.activateDevicePrefs(ACCOUNT.uid, PLAN_UID, 'd1', { online: false });
    device.setDevicePref('tab', TAB_2);
    applySnapshot(server.snapshot());
    setTabs([{ uid: TAB_1, key: 'UNO', name: 'Uno', icon: null, color: null, position: 0 }], {});
    device.ensureDeviceTab();
    expect(device.getDevicePref('tab')).toBeNull();
    expect(getState().prefs.tab).toBeNull();
  });
});

describe('«Volver a intentar» a failed edit (never applied twice)', () => {
  const ops: EditOp[] = [{ op: 'step.update', uid: STEP_C, set: { title: 'Reintento' } } as EditOp];

  async function connected(): Promise<void> {
    update({ session: { id: 7, uid: ACCOUNT.uid, username: 'ana', role: 'user', locale: 'es_CL', profile: {} as never, profileIncomplete: false, apiAccess: false, prefs: {} }, conn: 'live', offline: { ...initialOffline(), source: 'server' } });
    applySnapshot(await api.plan());
  }

  it('the first attempt was applied but its answer lost (and the connection stayed down): the retry finds it by its receipt and sends nothing', async () => {
    await connected();
    // Short confirmation times so the whole window passes quickly
    setAckTimes(30, 60);
    setOpTimes(10, 40);
    let firstId = '';
    const real = server.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const id = (init?.headers as Record<string, string> | undefined)?.['X-Op-Id'];
      if (id && !firstId && String(url) === '/api/plan/edit') {
        firstId = id;
        server.cutAfterCommit.add(id);
        try {
          return await real(url, init);
        } finally {
          // The connection stays down for the rest of the window (receipts, giving up)
          server.offline = true;
        }
      }
      return real(url, init);
    });
    await expect(commands.submitEdit(ops, { size: 'minor' })).rejects.toMatchObject({ code: 'ack-timeout' });
    expect(server.applied.get(firstId)).toBe(1);
    const posts = () => server.requests.filter((r) => r === 'POST /api/plan/edit').length;
    expect(posts()).toBe(1);
    server.offline = false;
    const r = await commands.submitEdit(ops, { size: 'minor' });
    expect(r.kind).toBe('sent');
    expect(posts()).toBe(1);
    expect(server.requests).toContain(`GET /api/ops/${firstId}`);
    expect(server.applied.get(firstId)).toBe(1);
    expect(server.rev).toBe(2);
  });

  it('the first attempt never arrived (and the connection stayed down): the retry sends it with the SAME identifier, once', async () => {
    await connected();
    setAckTimes(30, 60);
    setOpTimes(10, 40);
    server.offline = true;
    await expect(commands.submitEdit(ops, { size: 'minor' })).rejects.toBeTruthy();
    server.offline = false;
    const r = await commands.submitEdit(ops, { size: 'minor' });
    expect(r.kind).toBe('sent');
    expect([...server.applied.values()]).toEqual([1]);
    expect(server.titleOf(STEP_C)).toBe('Reintento');
    // The retry asked first what happened to the earlier attempt
    expect(server.requests.some((x) => x.startsWith('GET /api/ops/'))).toBe(true);
  });

  it('a failure with the queue open (offline-capable change): saved on the device with the same identifier', async () => {
    await connected();
    await queue.openQueue({ accountUid: ACCOUNT.uid, planUid: PLAN_UID, deviceUuid: '11111111-1111-4111-8111-111111111111' });
    applySnapshot(server.snapshot());
    server.offline = true;
    const r = await commands.submitEdit(ops, { size: 'minor' });
    expect(r.kind).toBe('queued');
    if (r.kind === 'queued') expect(r.entry.uncertain).toBe(true);
    expect(queue.pendingCount()).toBe(1);
  });
});
