import './offline/env.ts';
import { OFFLINE_SYNC } from '@plan/config';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { ACCOUNT, FakeServer, OTHER, PLAN_UID } from './offline/fakeServer.ts';

/**
 * REQ_OFFLINE_OPEN, REQ_OFFLINE_QUEUE: the storage of the device (IndexedDB through fake-indexeddb,
 * the same code that runs in the browser): atomic replacement of the copy (a failed write keeps the
 * previous one), the queue written once per identifier and read in order, the atomic end of a
 * replayed command, the isolation between accounts, the leases of the single sender, and what the
 * start finds (first visit, evicted, unreadable, newer, another installation, signed out).
 */

const { IdbVault, MemoryVault, openOfflineDb, scopeKey, VaultError } = await import('../src/app/offline/vault.ts');
const { checkSnapshot, readLocalStart } = await import('../src/app/offline/snapshot.ts');
const { installVault } = await import('../src/app/offline/vault.ts');
type SnapshotRecord = Awaited<ReturnType<InstanceType<typeof IdbVault>['readSnapshot']>> & object;
type QueueEntry = Awaited<ReturnType<InstanceType<typeof IdbVault>['listQueue']>>[number];

let factory: IDBFactory;
const open = async () => new IdbVault(await openOfflineDb(factory as unknown as globalThis.IDBFactory));
const installation = { id: '11111111-1111-4111-8111-111111111111', createdAt: '', persistent: true };
const server = new FakeServer();

const snapshot = (over: Partial<SnapshotRecord> = {}): SnapshotRecord =>
  ({
    key: scopeKey(ACCOUNT.uid, PLAN_UID),
    format: OFFLINE_SYNC.snapshotFormat,
    installationId: installation.id,
    accountUid: ACCOUNT.uid,
    planUid: PLAN_UID,
    savedAt: '2026-11-09T12:00:00.000Z',
    confirmedAt: '2026-11-09T12:00:00.000Z',
    epoch: 'e'.repeat(32),
    build: 'test',
    session: { id: 7, uid: ACCOUNT.uid, username: 'ana', role: 'user', locale: 'es_CL', profile: {}, profileIncomplete: false, apiAccess: false, prefs: {} },
    config: null,
    plan: server.snapshot(),
    notes: [],
    ...over,
  }) as SnapshotRecord;

const command = (order: number, over: Partial<QueueEntry> = {}): QueueEntry =>
  ({
    opId: `op${order}`.padEnd(32, '0'),
    scope: scopeKey(ACCOUNT.uid, PLAN_UID),
    accountUid: ACCOUNT.uid,
    planUid: PLAN_UID,
    deviceUuid: installation.id,
    order,
    commandVersion: 1,
    command: { kind: 'edit', ops: [] },
    targets: [],
    baseRev: 1,
    baseHead: null,
    baseEpoch: 'e'.repeat(32),
    createdAt: '',
    status: 'pending',
    attempts: 0,
    uncertain: false,
    previousOpIds: [],
    conflict: null,
    review: null,
    replaces: null,
    before: {},
    ...over,
  }) as QueueEntry;

beforeEach(() => {
  factory = new IDBFactory();
  (globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = factory;
  installVault(null);
  localStorage.clear();
});

describe('the copy of the plan', () => {
  it('is replaced atomically: a write that fails keeps the previous copy', async () => {
    const v = await open();
    await v.writeSnapshot(snapshot());
    const bad = snapshot({ savedAt: 'second' }) as SnapshotRecord & { broken?: unknown };
    bad.broken = () => undefined; // not cloneable: the transaction fails
    await expect(v.writeSnapshot(bad)).rejects.toBeInstanceOf(VaultError);
    expect((await v.readSnapshot(scopeKey(ACCOUNT.uid, PLAN_UID)))?.savedAt).toBe('2026-11-09T12:00:00.000Z');
    await v.writeSnapshot(snapshot({ savedAt: 'third' }));
    expect((await v.readSnapshot(scopeKey(ACCOUNT.uid, PLAN_UID)))?.savedAt).toBe('third');
  });

  it('survives closing and reopening the database', async () => {
    const v = await open();
    await v.writeSnapshot(snapshot());
    const again = await open();
    expect((await again.readSnapshot(scopeKey(ACCOUNT.uid, PLAN_UID)))?.plan.rev).toBe(1);
  });
});

describe('the queue', () => {
  it('is read in FIFO order whatever the order of the writes, one entry per identifier', async () => {
    const v = await open();
    await v.addCommand(command(2));
    await v.addCommand(command(1));
    await v.addCommand(command(3));
    expect((await v.listQueue(scopeKey(ACCOUNT.uid, PLAN_UID))).map((e) => e.order)).toEqual([1, 2, 3]);
    await expect(v.addCommand(command(1))).rejects.toBeInstanceOf(VaultError);
    expect(await v.listQueue(scopeKey(OTHER.uid, PLAN_UID))).toEqual([]);
  });

  it('refuses more than OFFLINE_SYNC.queueMax commands per scope (the oldest are never dropped)', async () => {
    const v = new MemoryVault();
    for (let i = 1; i <= OFFLINE_SYNC.queueMax; i++) await v.addCommand(command(i, { opId: String(i).padStart(32, '0') }));
    await expect(v.addCommand(command(OFFLINE_SYNC.queueMax + 1, { opId: 'last'.padEnd(32, '0') }))).rejects.toMatchObject({ kind: 'full' });
    expect((await v.listQueue(scopeKey(ACCOUNT.uid, PLAN_UID)))[0]?.order).toBe(1);
  });

  it('a replayed command leaves the queue in the same transaction as the new copy: all or nothing', async () => {
    const v = await open();
    await v.addCommand(command(1));
    const bad = snapshot() as SnapshotRecord & { broken?: unknown };
    bad.broken = () => undefined;
    await expect(v.commit({ remove: [command(1).opId], snapshot: bad })).rejects.toBeInstanceOf(VaultError);
    expect(await v.listQueue(scopeKey(ACCOUNT.uid, PLAN_UID))).toHaveLength(1);
    await v.commit({ remove: [command(1).opId], snapshot: snapshot({ savedAt: 'after' }) });
    expect(await v.listQueue(scopeKey(ACCOUNT.uid, PLAN_UID))).toHaveLength(0);
    expect((await v.readSnapshot(scopeKey(ACCOUNT.uid, PLAN_UID)))?.savedAt).toBe('after');
  });
});

describe('isolation between accounts and the single sender', () => {
  it('signing out erases the copy and the view of that account only; its queue and anchors stay private', async () => {
    const v = await open();
    await v.writeSnapshot(snapshot());
    await v.writeSnapshot(snapshot({ key: scopeKey(OTHER.uid, PLAN_UID), accountUid: OTHER.uid }));
    await v.addCommand(command(1));
    await v.writeAnchor({ scope: scopeKey(ACCOUNT.uid, PLAN_UID), accountUid: ACCOUNT.uid, planUid: PLAN_UID, deviceUuid: installation.id, token: 't', serverTime: '', rev: 1, epoch: '', savedAt: '', episode: null });
    await v.writePrefs({ key: `${ACCOUNT.uid}|${PLAN_UID}|${installation.id}`, version: 1, data: {} as never, dirty: false, updatedAt: '' });
    await v.wipeAccount(ACCOUNT.uid, true);
    expect(await v.readSnapshot(scopeKey(ACCOUNT.uid, PLAN_UID))).toBeNull();
    expect(await v.readPrefs(`${ACCOUNT.uid}|${PLAN_UID}|${installation.id}`)).toBeNull();
    expect(await v.listQueue(scopeKey(ACCOUNT.uid, PLAN_UID))).toHaveLength(1);
    expect(await v.readAnchor(scopeKey(ACCOUNT.uid, PLAN_UID))).not.toBeNull();
    expect(await v.readSnapshot(scopeKey(OTHER.uid, PLAN_UID))).not.toBeNull();
    await v.wipeAccount(ACCOUNT.uid, false);
    expect(await v.listQueue(scopeKey(ACCOUNT.uid, PLAN_UID))).toHaveLength(0);
  });

  it('a lease belongs to one tab until it is released or expires', async () => {
    const v = await open();
    expect(await v.lease('scope', 'tab-1', 1000, 0)).toBe(true);
    expect(await v.lease('scope', 'tab-2', 1000, 500)).toBe(false);
    expect(await v.lease('scope', 'tab-1', 1000, 600)).toBe(true);
    expect(await v.lease('scope', 'tab-2', 1000, 1700)).toBe(true);
    await v.release('scope', 'tab-1');
    expect(await v.lease('scope', 'tab-1', 1000, 1800)).toBe(false);
    await v.release('scope', 'tab-2');
    expect(await v.lease('scope', 'tab-1', 1000, 1800)).toBe(true);
  });
});

describe('what the start finds on the device', () => {
  const pointer = { accountUid: ACCOUNT.uid, username: 'ana', planUid: PLAN_UID, at: '', signedOut: false };

  it('a first visit: nothing', async () => {
    expect(await readLocalStart(installation)).toEqual({ kind: 'none' });
  });

  it('a copy of the last account, with its pending changes', async () => {
    const v = await open();
    installVault(v);
    await v.writeSnapshot(snapshot());
    await v.setMeta('pointer', pointer);
    await v.addCommand(command(1));
    const r = await readLocalStart(installation);
    expect(r.kind).toBe('copy');
    if (r.kind === 'copy') expect(r.pending).toHaveLength(1);
  });

  it('the profile had a copy and the browser evicted it: «evicted» (not a first visit)', async () => {
    const v = await open();
    installVault(v);
    localStorage.setItem('ap:offline:had-copy', ACCOUNT.uid);
    expect(await readLocalStart(installation)).toEqual({ kind: 'evicted' });
    await v.setMeta('pointer', pointer);
    expect(await readLocalStart(installation)).toEqual({ kind: 'evicted' });
  });

  it('signed out explicitly: the copy is not opened', async () => {
    const v = await open();
    installVault(v);
    await v.writeSnapshot(snapshot());
    await v.setMeta('pointer', { ...pointer, signedOut: true });
    expect(await readLocalStart(installation)).toEqual({ kind: 'none' });
  });

  it('unreadable, newer, or of another installation: never opened', async () => {
    const v = await open();
    installVault(v);
    await v.setMeta('pointer', pointer);
    await v.writeSnapshot(snapshot({ format: OFFLINE_SYNC.snapshotFormat + 1 }));
    expect(await readLocalStart(installation)).toEqual({ kind: 'incompatible' });
    await v.writeSnapshot(snapshot({ installationId: '22222222-2222-4222-8222-222222222222' }));
    expect(await readLocalStart(installation)).toEqual({ kind: 'corrupt' });
    await v.writeSnapshot(snapshot({ plan: { ...server.snapshot(), document: { plan: { uid: 'other' } } } as never }));
    expect(await readLocalStart(installation)).toEqual({ kind: 'corrupt' });
  });

  it('checkSnapshot: another account or plan than the pointer is foreign; a session of an administrator is not a copy', () => {
    expect(checkSnapshot(snapshot(), installation, pointer)).toBe('ok');
    expect(checkSnapshot(snapshot({ accountUid: OTHER.uid }), installation, pointer)).toBe('foreign');
    expect(checkSnapshot(snapshot({ session: { ...snapshot().session, role: 'admin' } }), installation, pointer)).toBe('corrupt');
    expect(checkSnapshot(null, installation, pointer)).toBe('corrupt');
    expect(checkSnapshot({ format: 0 }, installation, pointer)).toBe('corrupt');
  });

  it('no IndexedDB at all: the memory vault (nothing to open, the interface says it keeps nothing)', async () => {
    installVault(new MemoryVault());
    expect(await readLocalStart(installation)).toEqual({ kind: 'unavailable' });
  });
});
