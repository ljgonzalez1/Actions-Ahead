import { AUTO_REPLAY_MAX_S, DEVICES, FORMAT_VERSION, SECOND_MS } from '@plan/config';
import type { AdminUser, EditResponse, IntentResponse, OpResponse, PlanChangeResponse, PlanResponse, UploadPreviewResponse } from '@plan/core';
import type { EditOp } from '@plan/core/edit';
import { touchedByEdit, type DevicePrefsResponse, type DeviceRegisterResponse, type DevicesResponse, type SyncHelloResponse } from '@plan/core/offline';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { opScope } from '../src/db/opScope.ts';
import { withAccount } from '../src/db/util.ts';
import { rotateSyncEpoch } from '../src/services/epoch.ts';
import { touchedBy } from '../src/services/plans.ts';
import { SyncAnchors } from '../src/services/syncAnchor.ts';
import { ADMIN, ANA, codeOf, profile, startApp, uid, type Client, type TestApp } from './helpers.ts';

/**
 * Offline, server side: devices (REQ_DEVICE_UUID, REQ_DEVICE_AUTH), their own view
 * preferences (REQ_VIEW_DEVICE), the anchor of the six-hour rule and the hello
 * (REQ_OFFLINE_SYNC), the epoch guard of a restore, receipts of commands whose answer was
 * lost, conflicts (REQ_OFFLINE_CONFLICT) and the isolation between accounts (REQ_DEVICES_QA).
 */

let t: TestApp;
let ana: Client;
let bea: Client;
let anaUid = '';
/** The server clock of the anchors (moved by the tests of the six hours) */
let clockMs = Date.parse('2026-11-09T12:00:00Z');

const U = { plan: uid('planoffline'), line: uid('lineoffline'), a: uid('stepaoffline'), b: uid('stepboffline') };
const YAML = `format: ${FORMAT_VERSION}
plan:
  uid: "${U.plan}"
  title: Offline plan
lines:
  - uid: "${U.line}"
    id: HOUSE
    name: House
    steps:
      - { uid: "${U.a}", id: PURCHASE, title: Buy paint }
      - { uid: "${U.b}", id: PAINT, title: Paint the room, requires: PURCHASE }
`;

async function upload(c: Client, text: string): Promise<PlanChangeResponse> {
  const p = await c.ok<UploadPreviewResponse>(c.post('/api/plan/upload/preview', { text }));
  return c.ok<PlanChangeResponse>(c.post('/api/plan/upload/apply', { text, token: p.token }));
}

const register = (c: Client, uuid: string, extra: Record<string, unknown> = {}) => c.post('/api/devices', { uuid, ...extra });
const hello = (c: Client, device: string, anchor: string | null, plan = U.plan) => c.post('/api/sync/hello', { device, plan, anchor, commandVersion: 1, formatVersion: FORMAT_VERSION, pending: 1 });
const planOf = (c: Client) => c.ok<PlanResponse>(c.get('/api/plan'));
const epochNow = async () => (await t.db.kysely.selectFrom('app_settings').select('value').where('key', '=', 'sync_epoch').executeTakeFirst())?.value ?? '';

/**
 * A restore (the epoch rotates) ends every session (REQ_AUTH_SESSION): once this replica sees the
 * new generation of the data (it trusts the one it read for a moment), the sessions of before are
 * refused, and both people sign in again
 */
async function signInAgainAfterRestore(): Promise<void> {
  const old = ana;
  await vi.waitFor(async () => expect((await old.get('/api/auth/me')).statusCode).toBe(401), { timeout: 10_000, interval: 100 });
  ana = await t.login(ANA);
  bea = await t.login({ username: 'bea', password: 'Bea-pass-12345' });
}

beforeAll(async () => {
  t = await startApp();
  // Every anchor is signed and checked with a clock the tests control
  t.deps.anchors = new SyncAnchors(
    t.db,
    t.deps.devices,
    async () => 'test-session-secret-0123456789-abcdefghijklmnopq',
    () => clockMs,
  );
  ana = await t.login(ANA);
  await upload(ana, YAML);
  anaUid = (await ana.ok<{ user: { uid: string } }>(ana.get('/api/auth/me'))).user.uid;
  const admin = await t.login(ADMIN);
  await admin.ok<{ user: AdminUser }>(admin.post('/api/admin/users', { username: 'bea', password: 'Bea-pass-12345', ...profile('bea') }));
  bea = await t.login({ username: 'bea', password: 'Bea-pass-12345' });
});
afterAll(async () => t.close());

describe('REQ_DEVICE_UUID · registering a device', () => {
  it('registers a UUID once: the same request again returns the same row (a retry, two tabs)', async () => {
    const uuid = randomUUID();
    const first = await ana.ok<DeviceRegisterResponse>(register(ana, uuid, { label: 'Ana’s phone', platform: 'phone' }));
    expect(first).toMatchObject({ created: true, device: { uuid, label: 'Ana’s phone', platform: 'phone' } });
    expect(first.epoch).toMatch(/^[0-9a-f]{32}$/);
    const again = await ana.ok<DeviceRegisterResponse>(register(ana, uuid));
    expect(again.created).toBe(false);
    expect(again.device.createdAt).toBe(first.device.createdAt);
    const both = await Promise.all([register(ana, randomUUID()), register(ana, uuid), register(ana, uuid)]);
    expect(both.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    const rows = await t.db.kysely.selectFrom('devices').select('uuid').where('uuid', '=', uuid).execute();
    expect(rows).toHaveLength(1);
  });

  it('two registrations of a new UUID at the same moment make one row', async () => {
    const uuid = randomUUID();
    const r = await Promise.all([register(ana, uuid), register(ana, uuid), register(ana, uuid)]);
    expect(r.every((x) => x.statusCode === 200)).toBe(true);
    expect(r.filter((x) => (x.json() as DeviceRegisterResponse).created)).toHaveLength(1);
  });

  it('refuses what is not a UUID v4, and cleans the label', async () => {
    for (const bad of ['', 'abc', 'A1B2C3D4-0000-4000-8000-000000000000', uid('nodevice'), '00000000-0000-1000-8000-000000000000', 42]) expect(codeOf(await register(ana, bad as string))).toBe('invalid-body');
    const r = await ana.ok<DeviceRegisterResponse>(register(ana, randomUUID(), { label: '  Living\u0000 room\n tablet  ', platform: 'Bad Platform!' }));
    expect(r.device.label).toBe('Living room tablet');
    expect(r.device.platform).toBeNull();
  });

  it('a UUID registered by another account is refused (it never changes owner)', async () => {
    const uuid = randomUUID();
    await ana.ok(register(ana, uuid));
    const r = await register(bea, uuid);
    expect(r.statusCode).toBe(403);
    expect(codeOf(r)).toBe('device-forbidden');
    const owner = await t.db.kysely.selectFrom('devices').select('user_id').where('uuid', '=', uuid).executeTakeFirstOrThrow();
    const anaRow = await t.db.kysely.selectFrom('users').select('id').where('uid', '=', anaUid).executeTakeFirstOrThrow();
    expect(Number(owner.user_id)).toBe(Number(anaRow.id));
  });

  it('lists the devices of the account only, and forgets one (with its preferences and anchors)', async () => {
    const uuid = randomUUID();
    await ana.ok(register(ana, uuid));
    await ana.ok(ana.put(`/api/devices/${uuid}/prefs/${U.plan}`, { version: 0, data: { view: 'board' } }));
    await ana.ok(hello(ana, uuid, null));
    const mine = await ana.ok<DevicesResponse>(ana.get('/api/devices'));
    expect(mine.devices.some((d) => d.uuid === uuid)).toBe(true);
    expect((await bea.ok<DevicesResponse>(bea.get('/api/devices'))).devices.some((d) => d.uuid === uuid)).toBe(false);
    expect(codeOf(await bea.del(`/api/devices/${uuid}`))).toBe('device-forbidden');
    expect((await ana.del(`/api/devices/${uuid}`)).statusCode).toBe(204);
    expect(await t.db.kysely.selectFrom('device_prefs').select('version').where('device_uuid', '=', uuid).execute()).toEqual([]);
    expect(await t.db.kysely.selectFrom('sync_anchors').select('rev').where('device_uuid', '=', uuid).execute()).toEqual([]);
    // Cleared storage on the phone: a new UUID registers as a new device
    expect(codeOf(await ana.get(`/api/devices/${uuid}/prefs/${U.plan}`))).toBe('device-unknown');
  });
});

describe('REQ_DEVICE_AUTH · the device and the session', () => {
  it('a new session (renewed JWT) keeps the same device; the UUID is not the token', async () => {
    const uuid = randomUUID();
    await ana.ok(register(ana, uuid));
    await ana.ok(ana.put(`/api/devices/${uuid}/prefs/${U.plan}`, { version: 0, data: { tab: null, view: 'calendar' } }));
    // A JWT is issued per second: wait so the renewed one is really another token
    await new Promise((r) => setTimeout(r, 1100));
    const again = await t.login(ANA);
    expect(again.cookie).not.toBe(ana.cookie);
    const r = await again.ok<DevicePrefsResponse>(again.get(`/api/devices/${uuid}/prefs/${U.plan}`));
    expect(r.prefs).toMatchObject({ version: 1, data: { view: 'calendar' } });
    // Signing out ends the session, never the device
    await again.ok(again.post('/api/auth/logout'));
    expect((await again.get(`/api/devices/${uuid}/prefs/${U.plan}`)).statusCode).toBe(401);
    const back = await t.login(ANA);
    expect((await back.get(`/api/devices/${uuid}/prefs/${U.plan}`)).statusCode).toBe(200);
  });

  it('X-Device-Id is resolved on every request that carries it: unknown 409, foreign 403, malformed 400', async () => {
    const mine = randomUUID();
    await ana.ok(register(ana, mine));
    expect((await ana.get('/api/plan', { [DEVICES.header]: mine })).statusCode).toBe(200);
    expect(codeOf(await ana.get('/api/plan', { [DEVICES.header]: randomUUID() }))).toBe('device-unknown');
    expect(codeOf(await bea.get('/api/plan', { [DEVICES.header]: mine }))).toBe('device-forbidden');
    expect(codeOf(await ana.get('/api/plan', { [DEVICES.header]: 'not-a-uuid' }))).toBe('invalid-body');
  });

  it('a token of another account with the foreign UUID reaches nothing of it', async () => {
    const mine = randomUUID();
    await ana.ok(register(ana, mine));
    await ana.ok(ana.put(`/api/devices/${mine}/prefs/${U.plan}`, { version: 0, data: { view: 'board' } }));
    expect(codeOf(await bea.get(`/api/devices/${mine}/prefs/${U.plan}`))).toBe('device-forbidden');
    expect(codeOf(await bea.put(`/api/devices/${mine}/prefs/${U.plan}`, { version: 1, data: { view: 'diagram' } }))).toBe('device-forbidden');
    expect(codeOf(await hello(bea, mine, null))).toBe('device-forbidden');
  });
});

describe('REQ_VIEW_DEVICE · view preferences per account, plan and device', () => {
  it('starts with the defaults (version 0) and saves with optimistic versions', async () => {
    const uuid = randomUUID();
    await ana.ok(register(ana, uuid));
    const empty = await ana.ok<DevicePrefsResponse>(ana.get(`/api/devices/${uuid}/prefs/${U.plan}`));
    expect(empty.prefs).toMatchObject({ version: 0, data: { tab: null, view: 'diagram', camera: {}, board: {} }, updatedAt: null });
    const saved = await ana.ok<DevicePrefsResponse>(ana.put(`/api/devices/${uuid}/prefs/${U.plan}`, { version: 0, data: { view: 'board', board: { main: { filter: 'done' } } } }));
    expect(saved.prefs.version).toBe(1);
    // Another tab of the same device saved meanwhile: a stale version is refused (it merges and tries again)
    const stale = await ana.put(`/api/devices/${uuid}/prefs/${U.plan}`, { version: 0, data: { view: 'calendar' } });
    expect(stale.statusCode).toBe(409);
    expect(codeOf(stale)).toBe('device-prefs-conflict');
    const next = await ana.ok<DevicePrefsResponse>(ana.put(`/api/devices/${uuid}/prefs/${U.plan}`, { version: 1, data: { view: 'calendar' } }));
    expect(next.prefs).toMatchObject({ version: 2, data: { view: 'calendar' } });
  });

  it('two first saves at once: one wins, the other is told to merge', async () => {
    const uuid = randomUUID();
    await ana.ok(register(ana, uuid));
    const r = await Promise.all([ana.put(`/api/devices/${uuid}/prefs/${U.plan}`, { version: 0, data: { view: 'board' } }), ana.put(`/api/devices/${uuid}/prefs/${U.plan}`, { version: 0, data: { view: 'calendar' } })]);
    expect(r.map((x) => x.statusCode).sort()).toEqual([200, 409]);
  });

  it('two devices of the same account keep different tabs and views (navigating one never moves the other)', async () => {
    const phone = randomUUID();
    const laptop = randomUUID();
    await ana.ok(register(ana, phone));
    await ana.ok(register(ana, laptop));
    await ana.ok(ana.put(`/api/devices/${phone}/prefs/${U.plan}`, { version: 0, data: { view: 'board', board: { main: { filter: 'todo', lane: U.line } } } }));
    await ana.ok(ana.put(`/api/devices/${laptop}/prefs/${U.plan}`, { version: 0, data: { view: 'diagram', camera: { main: { k: 0.5, x: 10, y: -20 } } } }));
    const p = await ana.ok<DevicePrefsResponse>(ana.get(`/api/devices/${phone}/prefs/${U.plan}`));
    const l = await ana.ok<DevicePrefsResponse>(ana.get(`/api/devices/${laptop}/prefs/${U.plan}`));
    expect(p.prefs.data).toMatchObject({ view: 'board', board: { main: { filter: 'todo', lane: U.line } }, camera: {} });
    expect(l.prefs.data).toMatchObject({ view: 'diagram', camera: { main: { k: 0.5, x: 10, y: -20 } }, board: {} });
    // A view change never becomes a change of the plan for the other devices
    const before = await planOf(ana);
    await ana.ok(ana.put(`/api/devices/${phone}/prefs/${U.plan}`, { version: 1, data: { view: 'calendar' } }));
    const after = await planOf(ana);
    expect(after.seq).toBe(before.seq);
    expect(after.rev).toBe(before.rev);
  });

  it('checks every field on receipt: unknown keys, bad uids and out-of-range numbers are dropped', async () => {
    const uuid = randomUUID();
    await ana.ok(register(ana, uuid));
    const data = {
      view: 'gantt',
      tab: 'nope',
      __proto__: { admin: true },
      evil: '<script>',
      camera: { main: { k: 1e9, x: 0, y: 0 }, [U.line]: { k: 2, x: 1, y: 2 }, bad: { k: 1, x: 1, y: 1 } },
      calendar: { mode: 'week', cursor: '2026-13-01', rangeDays: 7 },
    };
    const r = await ana.ok<DevicePrefsResponse>(ana.put(`/api/devices/${uuid}/prefs/${U.plan}`, { version: 0, data }));
    expect(r.prefs.data).toEqual({ tab: null, view: 'diagram', camera: { [U.line]: { k: 2, x: 1, y: 2 } }, board: {}, kanban: {}, calendar: { mode: 'week', rangeDays: 7 }, editorMode: null, lineOrder: null, sidebarOpen: null, section: null });
    expect(JSON.stringify(r.prefs.data)).not.toMatch(/evil|admin|script/);
    expect(codeOf(await ana.put(`/api/devices/${uuid}/prefs/${U.plan}`, { version: -1, data: {} }))).toBe('invalid-body');
    expect(codeOf(await ana.put(`/api/devices/${uuid}/prefs/not-a-plan`, { version: 1, data: {} }))).toBe('invalid-body');
  });
});

describe('REQ_OFFLINE_SYNC · the anchor and the six-hour rule (server clock)', () => {
  let device = '';
  let anchor = '';
  beforeAll(async () => {
    device = randomUUID();
    await ana.ok(register(ana, device));
    clockMs = Date.parse('2026-11-09T12:00:00Z');
    const h = await ana.ok<SyncHelloResponse>(hello(ana, device, null));
    anchor = h.next.token;
  });

  it('a hello without an anchor: «missing» (no automatic replay); it returns the server time, epoch and plan', async () => {
    const h = await ana.ok<SyncHelloResponse>(hello(ana, device, null));
    expect(h.anchor).toEqual({ verdict: 'missing', elapsedMs: null, confirmedAt: null });
    expect(h.serverTimeMs).toBe(clockMs);
    expect(h.serverTime).toBe('2026-11-09T12:00:00.000Z');
    expect(h.epoch).toBe(await epochNow());
    expect(h.plan).toMatchObject({ uid: U.plan });
    expect(h.account).toBe(anaUid);
    expect(h.compatible).toEqual({ commandVersions: [1], formatVersion: FORMAT_VERSION, ready: true });
    expect(h.next).toMatchObject({ serverTime: h.serverTime, epoch: h.epoch, rev: h.plan.rev });
    const row = await t.db.kysely.selectFrom('sync_anchors').selectAll().where('device_uuid', '=', device).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ plan_uid: U.plan, server_time: h.serverTime, epoch: h.epoch });
  });

  const at = async (elapsedMs: number) => {
    clockMs = Date.parse('2026-11-09T12:00:00Z') + elapsedMs;
    return ana.ok<SyncHelloResponse>(hello(ana, device, anchor));
  };

  it('5 h 59 min 59 s and exactly 6 h: «fresh» (replay allowed)', async () => {
    const a = await at((AUTO_REPLAY_MAX_S - 1) * SECOND_MS);
    expect(a.anchor).toMatchObject({ verdict: 'fresh', elapsedMs: 21_599_000, confirmedAt: '2026-11-09T12:00:00.000Z' });
    const b = await at(AUTO_REPLAY_MAX_S * SECOND_MS);
    expect(b.anchor).toMatchObject({ verdict: 'fresh', elapsedMs: 21_600_000 });
  });

  it('6 h and 1 s: «stale» (the queue goes to review)', async () => {
    const r = await at((AUTO_REPLAY_MAX_S + 1) * SECOND_MS);
    expect(r.anchor).toMatchObject({ verdict: 'stale', elapsedMs: 21_601_000 });
  });

  it('an anchor in the future of the server (an inconsistent clock): «clock»', async () => {
    const r = await at(-SECOND_MS);
    expect(r.anchor.verdict).toBe('clock');
  });

  it('the phone clock, its time zone and its sleep never take part: only the server time of both ends', async () => {
    // The same anchor with a client that claims other times gives the same verdict (nothing of the client is read)
    clockMs = Date.parse('2026-11-09T12:00:00Z') + 2 * 3_600_000;
    const r = await ana.ok<SyncHelloResponse>(ana.post('/api/sync/hello', { device, plan: U.plan, anchor, commandVersion: 1, formatVersion: FORMAT_VERSION, pending: 3, clientTime: '1999-01-01T00:00:00-12:00' }));
    expect(r.anchor).toMatchObject({ verdict: 'fresh', elapsedMs: 7_200_000 });
  });

  it('a forged, cut or foreign anchor never passes', async () => {
    clockMs = Date.parse('2026-11-09T12:30:00Z');
    const [body, sig] = anchor.split('.') as [string, string];
    const forged = JSON.parse(Buffer.from(body, 'base64url').toString()) as Record<string, unknown>;
    forged['t'] = clockMs;
    const forgedBody = Buffer.from(JSON.stringify(forged)).toString('base64url');
    expect((await ana.ok<SyncHelloResponse>(hello(ana, device, `${forgedBody}.${sig}`))).anchor.verdict).toBe('invalid');
    expect((await ana.ok<SyncHelloResponse>(hello(ana, device, anchor.slice(0, -2)))).anchor.verdict).toBe('invalid');
    expect((await ana.ok<SyncHelloResponse>(hello(ana, device, 'garbage'))).anchor.verdict).toBe('invalid');
    // Another device of the same account, or another plan: «scope»
    const other = randomUUID();
    await ana.ok(register(ana, other));
    expect((await ana.ok<SyncHelloResponse>(hello(ana, other, anchor))).anchor.verdict).toBe('scope');
    expect((await ana.ok<SyncHelloResponse>(hello(ana, device, anchor, uid('otherplan')))).anchor.verdict).toBe('scope');
    expect(codeOf(await ana.post('/api/sync/hello', { device, plan: U.plan, anchor: 'x'.repeat(5000) }))).toBe('invalid-body');
  });

  it('a copy of another account: its anchor does not belong to the session (the second user syncs nothing of the first)', async () => {
    const beaDevice = randomUUID();
    await bea.ok(register(bea, beaDevice));
    const r = await bea.ok<SyncHelloResponse>(hello(bea, beaDevice, anchor));
    expect(r.anchor.verdict).toBe('scope');
    expect(r.account).not.toBe(anaUid);
  });

  it('after a restore (the epoch rotates) the anchor says «epoch»', async () => {
    clockMs = Date.parse('2026-11-09T12:10:00Z');
    const before = await ana.ok<SyncHelloResponse>(hello(ana, device, null));
    await rotateSyncEpoch(t.db.kysely);
    await signInAgainAfterRestore();
    const r = await ana.ok<SyncHelloResponse>(hello(ana, device, before.next.token));
    expect(r.anchor.verdict).toBe('epoch');
    expect(r.epoch).not.toBe(before.epoch);
  });
});

describe('REQ_OFFLINE_SYNC · replaying commands: epoch, receipts, one application', () => {
  let device = '';
  beforeAll(async () => {
    device = randomUUID();
    await ana.ok(register(ana, device));
  });
  const headers = async (opId: string, epoch?: string) => ({ 'x-op-id': opId, [DEVICES.header]: device, [DEVICES.epochHeader]: epoch ?? (await epochNow()) });
  const titleOf = async (stepUid: string) => (await planOf(ana)).document.lines.flatMap((l) => l.steps).find((s) => s.uid === stepUid)?.title;

  it('a command of the current epoch is applied once; the same identifier again returns the kept answer', async () => {
    const p = await planOf(ana);
    const opId = `offline-${randomUUID()}`;
    const body = { rev: p.rev, ops: [{ op: 'step.update', uid: U.a, set: { title: 'Buy white paint' } }] satisfies EditOp[] };
    const first = await ana.send('POST', '/api/plan/edit', body, await headers(opId));
    expect(first.statusCode).toBe(200);
    const rev = (first.json() as EditResponse).rev;
    // The answer was lost: the receipt says it was applied, and resending never applies it twice
    const receipt = await ana.ok<OpResponse>(ana.get(`/api/ops/${opId}`));
    expect(receipt.op).toMatchObject({ status: 'done', httpStatus: 200 });
    const again = await ana.send('POST', '/api/plan/edit', body, await headers(opId));
    expect(again.statusCode).toBe(200);
    expect(again.headers['x-op-replay']).toBe('1');
    expect((again.json() as EditResponse).rev).toBe(rev);
    expect((await planOf(ana)).rev).toBe(rev);
    expect(await titleOf(U.a)).toBe('Buy white paint');
  });

  it('two tabs send the same command at once after reconnecting: a single application', async () => {
    const p = await planOf(ana);
    const opId = `offline-${randomUUID()}`;
    const body = { rev: p.rev, ops: [{ op: 'step.update', uid: U.b, set: { title: 'Paint the room (two coats)' } }] satisfies EditOp[] };
    const h = await headers(opId);
    const r = await Promise.all([ana.send('POST', '/api/plan/edit', body, h), ana.send('POST', '/api/plan/edit', body, h)]);
    expect(r.map((x) => x.statusCode).every((s) => s === 200 || s === 202)).toBe(true);
    const after = await planOf(ana);
    expect(after.rev).toBe(p.rev + 1);
  });

  it('a command written on another epoch is refused before it runs (nothing registered, nothing written)', async () => {
    const p = await planOf(ana);
    const opId = `offline-${randomUUID()}`;
    const r = await ana.send('POST', '/api/plan/edit', { rev: p.rev, ops: [{ op: 'step.update', uid: U.a, set: { title: 'From another epoch' } }] }, await headers(opId, 'f'.repeat(32)));
    expect(r.statusCode).toBe(409);
    expect(codeOf(r)).toBe('epoch-mismatch');
    expect((await planOf(ana)).rev).toBe(p.rev);
    expect(codeOf(await ana.get(`/api/ops/${opId}`))).toBe('op-unknown');
    expect(codeOf(await ana.send('POST', '/api/plan/edit', { rev: p.rev, ops: [] }, await headers(`offline-${randomUUID()}`, 'not-hex')))).toBe('invalid-body');
  });

  it('a restore that switches the epoch after the early check still stops the change inside its transaction (nothing written)', async () => {
    const userId = Number((await t.db.kysely.selectFrom('users').select('id').where('username', '=', ANA.username).executeTakeFirstOrThrow()).id);
    const before = await planOf(ana);
    // The early check of the preHandler saw this epoch…
    const seen = await epochNow();
    const opId = `offline-${randomUUID()}`;
    expect(await t.deps.ops.begin(userId, opId, 'POST /api/plan/edit')).toBeNull();
    // …and a restore rotated it before the handler opened its transaction
    await rotateSyncEpoch(t.db.kysely);
    await signInAgainAfterRestore();
    let wrote = false;
    const run = opScope.run({ userId, opId, epoch: seen }, () =>
      withAccount(t.db, userId, null, async () => {
        wrote = true;
      }),
    );
    await expect(run).rejects.toMatchObject({ status: 409, code: 'epoch-mismatch', extra: { params: { epoch: await epochNow() } } });
    expect(wrote).toBe(false);
    const op = await t.db.kysely.selectFrom('operations').select('status').where('user_id', '=', userId).where('op_id', '=', opId).executeTakeFirst();
    expect(op?.status).toBe('running');
    expect((await planOf(ana)).rev).toBe(before.rev);
    // The same change prepared on the current epoch goes through
    const fresh = `offline-${randomUUID()}`;
    await t.deps.ops.begin(userId, fresh, 'POST /api/plan/edit');
    await opScope.run({ userId, opId: fresh, epoch: await epochNow() }, () =>
      withAccount(t.db, userId, null, async () => {
        wrote = true;
      }),
    );
    expect(wrote).toBe(true);
  });

  it('the same step changed on another device: conflict, nothing overwritten (no last write wins)', async () => {
    const p = await planOf(ana);
    // Another device changes the title first
    await ana.ok(ana.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'step.update', uid: U.a, set: { title: 'Buy blue paint' } }] }));
    const r = await ana.send('POST', '/api/plan/edit', { rev: p.rev, ops: [{ op: 'step.update', uid: U.a, set: { title: 'Buy green paint' } }] }, await headers(`offline-${randomUUID()}`));
    expect(r.statusCode).toBe(409);
    expect(codeOf(r)).toBe('plan-conflict');
    expect(await titleOf(U.a)).toBe('Buy blue paint');
  });

  it('a change of another step meanwhile is independent: accepted on the newer revision (merged)', async () => {
    const p = await planOf(ana);
    await ana.ok(ana.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'step.update', uid: U.b, set: { title: 'Paint the living room' } }] }));
    const r = await ana.ok<EditResponse>(ana.send('POST', '/api/plan/edit', { rev: p.rev, ops: [{ op: 'step.update', uid: U.a, set: { title: 'Buy a roller' } }] }, await headers(`offline-${randomUUID()}`)));
    expect(r.merged).toBe(true);
    expect(await titleOf(U.a)).toBe('Buy a roller');
    expect(await titleOf(U.b)).toBe('Paint the living room');
  });

  it('progress made offline: the version of the step is its precondition (a change elsewhere is a conflict)', async () => {
    const p = await planOf(ana);
    const version = p.nodes[U.a]?.version ?? 0;
    const opId = `offline-${randomUUID()}`;
    const ok = await ana.ok<IntentResponse>(ana.send('POST', '/api/state/intent', { version, intent: { type: 'check', nodeId: U.a } }, await headers(opId)));
    expect(ok.records[U.a]).toMatchObject({ checked: true, version: version + 1 });
    // A second intent prepared on the same base: refused, the first one stays
    const stale = await ana.send('POST', '/api/state/intent', { version, intent: { type: 'uncheck', nodeId: U.a } }, await headers(`offline-${randomUUID()}`));
    expect(codeOf(stale)).toBe('state-conflict');
    expect((await planOf(ana)).nodes[U.a]).toMatchObject({ checked: true });
    // The same identifier again: its kept answer, the version is not raised twice
    const replay = await ana.ok<IntentResponse>(ana.send('POST', '/api/state/intent', { version, intent: { type: 'check', nodeId: U.a } }, await headers(opId)));
    expect(replay.records[U.a]?.version).toBe(version + 1);
  });

  it('an edit of a step deleted on the server is refused (the client shows the conflict)', async () => {
    const p = await planOf(ana);
    const gone = uid('stepdeleted');
    await ana.ok(ana.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'step.create', uid: gone, line: U.line, step: { id: 'ERASE', title: 'Step that is deleted' } }] }));
    const mid = await planOf(ana);
    await ana.ok(ana.post('/api/plan/edit', { rev: mid.rev, ops: [{ op: 'step.delete', uid: gone }] }));
    const r = await ana.send('POST', '/api/plan/edit', { rev: mid.rev, ops: [{ op: 'step.update', uid: gone, set: { title: 'Edited offline' } }] }, await headers(`offline-${randomUUID()}`));
    expect(r.statusCode).toBeGreaterThanOrEqual(400);
    expect(['plan-conflict', 'plan-invalid']).toContain(codeOf(r));
  });
});

describe('account deletion removes its devices, preferences and anchors', () => {
  it('nothing is left behind', async () => {
    const admin = await t.login(ADMIN);
    const created = await admin.ok<{ user: AdminUser }>(admin.post('/api/admin/users', { username: 'caro', password: 'Expensive-pass-12345', ...profile('caro') }));
    const caro = await t.login({ username: 'caro', password: 'Expensive-pass-12345' });
    const uuid = randomUUID();
    await caro.ok(register(caro, uuid));
    const p = await planOf(caro);
    await caro.ok(caro.put(`/api/devices/${uuid}/prefs/${p.document.plan.uid}`, { version: 0, data: { view: 'board' } }));
    await caro.ok(hello(caro, uuid, null, p.document.plan.uid));
    expect((await admin.del(`/api/admin/users/${created.user.id}`)).statusCode).toBeLessThan(300);
    for (const table of ['devices', 'device_prefs', 'sync_anchors'] as const) expect(await t.db.kysely.selectFrom(table).select('user_id').where('user_id', '=', created.user.id).execute()).toEqual([]);
  });
});

describe('the rule of what an edit touches is the same in the browser and the API', () => {
  it('touchedByEdit (core) equals touchedBy (plans.ts) for every kind of operation', () => {
    const cases: EditOp[][] = [
      [{ op: 'plan.update', set: { title: 'x' } }],
      [{ op: 'timeline.replace', items: [] }],
      [{ op: 'line.create', uid: U.line, line: { name: 'L' } }],
      [{ op: 'line.create', line: { name: 'L' } }],
      [{ op: 'line.update', uid: U.line, set: { name: 'L' } }],
      [{ op: 'line.update', uid: U.line, set: { id: 'NEW' } }],
      [{ op: 'line.delete', uid: U.line, steps: 'move', target: uid('otra') }],
      [{ op: 'line.reorder', order: [U.line] }],
      [{ op: 'step.create', uid: U.a, line: U.line, step: { title: 'x' } }],
      [{ op: 'step.update', uid: U.a, set: { title: 'x' } }],
      [{ op: 'step.update', uid: U.a, set: { id: 'NEW_ONE' } }],
      [{ op: 'step.move', uid: U.a, line: U.line }],
      [{ op: 'step.delete', uid: U.a }],
      [
        { op: 'step.update', uid: U.a, set: { title: 'x' } },
        { op: 'step.update', uid: U.b, set: { title: 'y' } },
      ],
      [{ op: 'step.update', uid: U.a, set: { group: 'BOX' } }],
      [{ op: 'group.create', uid: uid('grupo'), group: { name: 'Box' } }],
      [{ op: 'group.update', uid: uid('grupo'), set: { name: 'Big box' } }],
      [{ op: 'group.update', uid: uid('grupo'), set: { id: 'BOX_2' } }],
      [{ op: 'group.reorder', parent: null, order: [uid('grupo')] }],
      [{ op: 'group.delete', uid: uid('grupo') }],
    ];
    for (const ops of cases) expect([...touchedByEdit(ops)].sort()).toEqual([...touchedBy(ops)].sort());
    // Every change of the tree of groups, and of the group of a step, meets the others
    expect(touchedByEdit([{ op: 'step.update', uid: U.a, set: { group: 'BOX' } }]).has('groups')).toBe(true);
    expect(touchedByEdit([{ op: 'group.delete', uid: uid('grupo') }])).toEqual(new Set([uid('grupo'), 'groups', 'plan']));
    expect(touchedByEdit([{ op: 'group.update', uid: uid('grupo'), set: { name: 'Only the name' } }])).toEqual(new Set([uid('grupo')]));
  });
});
