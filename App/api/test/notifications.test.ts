import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { NOTIFICATIONS, REPLACE_CONFIRMATIONS } from '@plan/config';
import type { PushDeviceStatus, UploadPreviewResponse } from '@plan/core';
import { expect, it, vi } from 'vitest';
import { Notifications } from '../src/services/notifications.ts';
import { ANA, quiet, startApp } from './helpers.ts';

it('deduplicates per-device reminders across workers, retries a temporary failure and revokes one device', async () => {
  const app = await startApp();
  const user = await app.login(ANA);
  const other = await app.login(ANA);
  const first = randomUUID();
  const second = randomUUID();
  const keys = { p256dh: createECDH('prime256v1').generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url') };
  const endpoint = (device: string) => `https://fcm.googleapis.com/fcm/send/qa-${device}`;
  let now = new Date('2032-08-10T12:00:00Z');
  const clock = () => now;
  let temporarilyUnavailable = true;
  type Transport = NonNullable<ConstructorParameters<typeof Notifications>[4]>;
  const transport = vi.fn<Transport>(async (subscription) => {
    if (temporarilyUnavailable && subscription.endpoint === endpoint(second)) {
      temporarilyUnavailable = false;
      throw Object.assign(new Error('QA temporary failure'), { statusCode: 503 });
    }
    return {};
  });
  const workers = [new Notifications(app.db, app.cfg, app.deps.plans, quiet, transport, clock),
    new Notifications(app.db, app.cfg, app.deps.plans, quiet, transport, clock)];
  try {
    const text = `format: 8
plan: { title: Reminders, timezone: UTC }
lines:
  - id: TEST
    name: Reminders
    steps: [{ id: EVENT, title: Scheduled reminder, requires: none, date: '2032-08-11 12:00' }]
`;
    const preview = await user.ok<UploadPreviewResponse>(user.post('/api/plan/upload/preview', { text, intent: 'replace' }));
    await user.ok(user.post('/api/plan/upload/apply', { text, intent: 'replace', token: preview.token, confirmations: REPLACE_CONFIRMATIONS }));
    for (const device of [first, second]) {
      expect((await user.post('/api/push/subscribe', { device, endpoint: endpoint(device), keys })).statusCode).toBe(204);
    }
    await Promise.all(workers.map((worker) => worker.start()));
    await Promise.all(workers.map((worker) => worker.runDue()));
    expect(transport).toHaveBeenCalledTimes(2);
    now = new Date(now.getTime() + NOTIFICATIONS.tickMs);
    await Promise.all(workers.map((worker) => worker.runDue()));
    const calls = transport.mock.calls.map(([subscription, data]) => ({ endpoint: subscription.endpoint, payload: JSON.parse(String(data)) }));
    expect(calls.filter((call) => call.endpoint === endpoint(first))).toHaveLength(1);
    const repeated = calls.filter((call) => call.endpoint === endpoint(second));
    expect(repeated).toHaveLength(2);
    expect(repeated[0]!.payload).toMatchObject({ deviceId: second, tag: repeated[1]!.payload.tag });
    const jobs = await app.db.kysely.selectFrom('push_jobs').select(['device_id', 'attempts', 'outcome']).execute();
    expect(jobs).toEqual(expect.arrayContaining([
      { device_id: first, attempts: 1, outcome: 'sent' },
      { device_id: second, attempts: 2, outcome: 'sent' },
    ]));
    expect((await user.post('/api/auth/logout', { device: first })).statusCode).toBe(204);
    const status = (device: string) => other.ok<PushDeviceStatus>(other.get(`/api/push/status?device=${device}`));
    expect((await status(first)).endpointHash).toBeNull();
    expect((await status(second)).endpointHash).toBeTruthy();
  } finally {
    await Promise.all(workers.map((worker) => worker.stop()));
    await app.close();
  }
});
