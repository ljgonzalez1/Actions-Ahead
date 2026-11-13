import type { PlanResponse, UploadPreviewResponse } from '@plan/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { reminderKeyOf } from '../src/services/reminders.ts';
import { ANA, startApp, uid, type Client, type TestApp } from './helpers.ts';
import { FORMAT_VERSION } from '@plan/config';

/**
 * Server area · reminders of occurrences (REQ_RECURRENCE_NOTIFY, REQ_PUSH_SEND) and push subscriptions
 * per device (REQ_PUSH_SUBSCRIPTION): one durable job per occurrence + rule + channel, recomputed when the
 * series or an occurrence moves, withdrawn when it is cancelled or done; claimed once by several
 * sweepers; 404/410 retire the subscription; transient failures retry with the same key.
 */

let t: TestApp;
let ana: Client;
let clock = Date.now();
const sent: Array<{ endpoint: string; body: string; topic: unknown }> = [];
let failWith: number | null = null;

const SERIES = uid('stepserieswalk');
const PLAN = uid('planreminders');
/** Local wall time «YYYY-MM-DD HH:MM» in UTC (the series' zone is UTC) */
const local = (d: Date) => d.toISOString().slice(0, 16).replace('T', ' ');
const keyOf = (d: Date) => d.toISOString().slice(0, 16);
const hourStart = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 + 3_600_000);
const occ = (days: number) => new Date(hourStart.getTime() + days * 86_400_000);

const yaml = (exceptions = '') => `format: ${FORMAT_VERSION}
plan:
  uid: "${PLAN}"
  title: Recordatorios
  start: 2026-11-01
  zone: UTC
lines:
  - uid: "${uid('linereminder')}"
    id: SAL
    name: Health
    steps:
      - uid: "${SERIES}"
        id: CAM
        title: Walk
        recurrence:
          every: 1 d
          from: "${local(occ(0))}"
          count: 10
          zone: UTC
${exceptions}`;

async function upload(text: string, route: 'replace' | 'modify') {
  const p = await ana.ok<UploadPreviewResponse>(ana.post('/api/plan/upload/preview', { files: [{ name: 'tasks.yaml', text }], route }));
  await ana.ok(ana.post('/api/plan/upload/apply', { token: p.token, confirmations: ['replace-plan', 'lose-content'] }));
}
const jobs = async () => {
  const userId = (await t.deps.accounts.byUsername(ANA.username))?.id ?? 0;
  return t.db.kysely.selectFrom('reminder_jobs').selectAll().where('user_id', '=', userId).orderBy('due_at').execute();
};
const SUB = (n: number) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/dispositivo-${n}`, keys: { p256dh: 'BPp256dhClaveDePrueba0123456789', auth: 'authClaveDePrueba01' } });

beforeAll(async () => {
  t = await startApp({}, undefined, { now: () => clock });
  ana = await t.login(ANA);
  t.deps.push.transport = async (sub, body, opts) => {
    if (failWith !== null) throw Object.assign(new Error('push failed'), { statusCode: failWith });
    sent.push({ endpoint: sub.endpoint, body, topic: opts['topic'] });
    return {};
  };
  await upload(yaml(), 'replace');
});
afterAll(async () => t.close());

describe('REQ_PUSH_SUBSCRIPTION · one subscription per account and device', () => {
  it('is idempotent, a rotated endpoint replaces the old one of the device, two devices keep two', async () => {
    const d1 = { 'x-device-id': '0f8fad5b-d9cb-469f-a165-70867728950e' };
    const d2 = { 'x-device-id': '1e2d3c4b-5a69-4788-9a1b-2c3d4e5f6071' };
    await ana.ok(ana.post('/api/devices', { uuid: d1['x-device-id'] }));
    await ana.ok(ana.post('/api/devices', { uuid: d2['x-device-id'] }));
    expect((await ana.post('/api/push/subscribe', SUB(1), d1)).statusCode).toBe(204);
    expect((await ana.post('/api/push/subscribe', SUB(1), d1)).statusCode).toBe(204);
    await ana.post('/api/push/subscribe', SUB(2), d1);
    await ana.post('/api/push/subscribe', SUB(3), d2);
    const list = (await ana.ok<{ subscriptions: Array<{ device: string | null }> }>(ana.get('/api/push/subscriptions'))).subscriptions;
    expect(list.map((s) => s.device).sort()).toEqual([d1['x-device-id'], d2['x-device-id']].sort());
    expect(JSON.stringify(list)).not.toContain('fcm.googleapis.com');
  });
});

describe('REQ_RECURRENCE_NOTIFY · one job per occurrence, following the series', () => {
  it('schedules the next occurrences with stable keys', async () => {
    const j = await jobs();
    expect(j.length).toBeGreaterThanOrEqual(10);
    expect(j[0]).toMatchObject({ reminder_key: reminderKeyOf(SERIES, keyOf(occ(0))), status: 'pending', due_at: occ(0).toISOString() });
  });

  it('a moved occurrence moves its reminder; a cancelled one withdraws it; a done one too', async () => {
    const moved = new Date(occ(1).getTime() + 2 * 3_600_000);
    await upload(yaml(`          exceptions:\n            - { original: "${local(occ(1))}", moved_to: "${local(moved)}" }\n            - { original: "${local(occ(2))}", cancelled: true }\n`), 'modify');
    const j = await jobs();
    expect(j.find((x) => x.occ_key === keyOf(occ(1)))).toMatchObject({ status: 'pending', due_at: moved.toISOString() });
    expect(j.find((x) => x.occ_key === keyOf(occ(2)))?.status).toBe('cancelled');
    const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    await ana.ok(ana.post('/api/state/intent', { intent: { type: 'occurrence', nodeId: SERIES, key: keyOf(occ(3)), status: 'done' }, version: p.nodes[SERIES]?.version ?? 0 }));
    expect((await jobs()).find((x) => x.occ_key === keyOf(occ(3)))?.status).toBe('cancelled');
  });

  it('two sweepers send a due reminder once, to every device, with a stable topic and the link to its occurrence', async () => {
    clock = occ(0).getTime() + 1000;
    sent.length = 0;
    const [a, b] = await Promise.all([t.deps.reminders.runDue(), t.deps.reminders.runDue()]);
    expect(a.sent + b.sent).toBe(1);
    expect(sent).toHaveLength(2);
    const payload = JSON.parse(sent[0]?.body ?? '{}') as { title: string; url: string; tag: string };
    expect(payload.url).toBe(`/?step=${SERIES}&occurrence=${encodeURIComponent(keyOf(occ(0)))}`);
    expect(payload.tag).toBe(reminderKeyOf(SERIES, keyOf(occ(0))));
    expect(payload.title).toContain('Walk');
    expect(sent[0]?.topic).toBe(sent[1]?.topic);
    expect((await jobs()).find((x) => x.occ_key === keyOf(occ(0)))?.status).toBe('sent');
    // Nothing more is due now
    expect((await t.deps.reminders.runDue()).sent).toBe(0);
  });

  it('a transient failure keeps the same reminder for later; 410 retires the subscriptions', async () => {
    clock = occ(1).getTime() + 2 * 3_600_000 + 1000;
    failWith = 503;
    const r = await t.deps.reminders.runDue();
    expect(r.retried).toBe(1);
    const j = (await jobs()).find((x) => x.occ_key === keyOf(occ(1)));
    expect(j).toMatchObject({ status: 'pending', last_error: 'transient', attempts: 1 });
    failWith = 410;
    clock = Date.parse(j?.next_attempt_at ?? '') + 1;
    await t.deps.reminders.runDue();
    expect((await ana.ok<{ subscriptions: unknown[] }>(ana.get('/api/push/subscriptions'))).subscriptions).toHaveLength(0);
    failWith = null;
  });

  it('a reminder far past its time is not sent (the server was down)', async () => {
    clock = occ(4).getTime() + 2 * 3_600_000;
    await ana.post('/api/push/subscribe', SUB(9), { 'x-device-id': '0f8fad5b-d9cb-469f-a165-70867728950e' });
    sent.length = 0;
    await t.deps.reminders.runDue(500);
    expect(sent).toHaveLength(0);
    expect((await jobs()).find((x) => x.occ_key === keyOf(occ(4)))).toMatchObject({ status: 'cancelled', last_error: 'stale' });
  });
  it('a cancelled series (REQ_CANCEL_NODE) reminds of nothing; brought back, its reminders are scheduled again', async () => {
    const future = (await jobs()).filter((x) => Date.parse(x.due_at) > clock);
    expect(future.some((x) => x.status === 'pending')).toBe(true);
    let p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    await ana.ok(ana.post('/api/state/intent', { intent: { type: 'cancel', nodeId: SERIES }, version: p.nodes[SERIES]?.version ?? 0 }));
    const after = (await jobs()).filter((x) => Date.parse(x.due_at) > clock);
    expect(after.filter((x) => x.status === 'pending')).toEqual([]);
    expect(after.some((x) => x.status === 'cancelled' && x.last_error === 'withdrawn')).toBe(true);
    // A claimed one is dropped just before sending too
    sent.length = 0;
    clock = Date.parse(future[0]?.due_at ?? '') + 1000;
    await t.deps.reminders.runDue();
    expect(sent).toHaveLength(0);
    p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    await ana.ok(ana.post('/api/state/intent', { intent: { type: 'uncancel', nodeId: SERIES }, version: p.nodes[SERIES]?.version ?? 0 }));
    expect((await jobs()).some((x) => x.status === 'pending' && Date.parse(x.due_at) > clock)).toBe(true);
  });
});
