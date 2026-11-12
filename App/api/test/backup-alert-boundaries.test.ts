/** Calendar-boundary + persistence tests for the actual backup alert service.
 * Synthetic PostgreSQL backup_control rows model a stalled worker; replication
 * itself is exercised separately against two disposable PostgreSQL clusters.
 */
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { backupMailVerified, confirmBackupMailVerification, deliverBackupAlerts, requestBackupMailVerification } from '../src/services/backupAlertMail.ts';
import { readReplicationBackup, setReplicationBackupEnabled } from '../src/services/replicationBackup.ts';
import type { Mailer, MailMessage } from '../src/services/mailer.ts';
import { getSetting, setSetting } from '../src/db/util.ts';
import type { ServerConfig } from '../src/config/env.ts';
import { quiet, startApp, type TestApp } from './helpers.ts';

const HOUR = 3_600_000;
const START = Date.parse('2026-11-01T00:00:00.000Z');
let t: TestApp;
let cfg: ServerConfig;
const deliveries: MailMessage[] = [];
const outbound = {
  enabled: true,
  deliver: vi.fn(async (message: MailMessage) => { deliveries.push(message); return { ok: true }; }),
} as unknown as Mailer;
const at = (deltaMs: number) => new Date(START + deltaMs);

beforeAll(async () => {
  t = await startApp();
  cfg = { ...t.cfg, mail: {
    host: 'localhost', port: 2525, security: 'none', username: 'qa-user', password: 'qa-pass',
    from: 'qa@example.invalid', fromName: null, adminEmail: 'admin@example.invalid',
  } };
  await sql`create table public.backup_control (singleton boolean primary key, enabled boolean not null, generation bigint not null, state text not null, last_success_at timestamptz, stalled_since timestamptz, error_code text, pending_bytes bigint, changed_at timestamptz not null)`.execute(t.db.kysely);
  await sql`create table public.backup_alert_claims (episode text not null, interval_number bigint not null, claimed_at timestamptz default now(), result text default 'claimed', primary key(episode,interval_number))`.execute(t.db.kysely);
  await sql`insert into public.backup_control(singleton,enabled,generation,state,stalled_since,changed_at) values(true,true,1,'delayed',${at(0).toISOString()}::timestamptz,now())`.execute(t.db.kysely);
});
afterAll(async () => t.close());

async function verify() {
  let captured = '';
  const mailer = { send: (message: MailMessage) => { captured = message.text; } } as unknown as Mailer;
  await requestBackupMailVerification(t.db, cfg, quiet, mailer);
  const code = captured.match(/\b\d{8}\b/)?.[0];
  expect(code).toMatch(/^\d{8}$/);
  await confirmBackupMailVerification(t.db, cfg, code!);
  expect(await backupMailVerified(t.db, cfg)).toBe(true);
}
async function alert(time: Date, sender = outbound, settings = cfg) {
  await deliverBackupAlerts(t.db, settings, quiet, sender, time);
}

describe('backup alerts: exact six-hour boundaries and persistent delivery claims', () => {
  it('cannot emit when SMTP verification is absent, even after six hours', async () => {
    await alert(at(24 * HOUR));
    expect(deliveries).toHaveLength(0);
    await verify();
  });

  it('first alarm is exactly six hours after the beginning of the episode', async () => {
    await alert(at(6 * HOUR - 1));
    expect(deliveries).toHaveLength(0);
    await alert(at(6 * HOUR));
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.text).toContain('Alert interval: 1');
  });

  it('retries from a second API or restarted worker do not duplicate a six-hour claim', async () => {
    const second = { ...outbound, deliver: vi.fn(async (message: MailMessage) => { deliveries.push(message); return { ok: true }; }) } as unknown as Mailer;
    await Promise.all([alert(at(6 * HOUR + 1)), alert(at(6 * HOUR + 30), second)]);
    expect(deliveries).toHaveLength(1);
    expect((await sql<{ result: string }>`select result from public.backup_alert_claims where interval_number=1`.execute(t.db.kysely)).rows).toMatchObject([{ result: 'sent' }]);
  });

  it('next interval sends one new alarm, never a burst of missed intervals', async () => {
    await alert(at(12 * HOUR - 1));
    expect(deliveries).toHaveLength(1);
    await alert(at(12 * HOUR));
    expect(deliveries).toHaveLength(2);
    expect(deliveries[1]?.text).toContain('Alert interval: 2');
    await alert(at(26 * HOUR));
    expect(deliveries).toHaveLength(3);
    expect(deliveries[2]?.text).toContain('Alert interval: 4');
    expect((await sql<{ interval_number: string }>`select interval_number from public.backup_alert_claims`.execute(t.db.kysely)).rows).toHaveLength(3);
  });

  it('disabling SMTP, disabling backup or recovery blocks further emails', async () => {
    await alert(at(30 * HOUR), { ...outbound, enabled: false } as Mailer);
    expect(deliveries).toHaveLength(3);
    const stopped = await setReplicationBackupEnabled(t.db, false, 1);
    expect(stopped).toMatchObject({ enabled: false, generation: 2, state: 'disabling' });
    await sql`update public.backup_control set state='disabled' where singleton=true`.execute(t.db.kysely);
    await alert(at(30 * HOUR));
    expect(deliveries).toHaveLength(3);
    const resumed = await setReplicationBackupEnabled(t.db, true, 2);
    expect(resumed).toMatchObject({ enabled: true, generation: 3, state: 'initializing' });
    await sql`update public.backup_control set state='available',stalled_since=null where singleton=true`.execute(t.db.kysely);
    await alert(at(48 * HOUR));
    expect(deliveries).toHaveLength(3);
    await expect(setReplicationBackupEnabled(t.db, false, 2)).rejects.toMatchObject({ status: 409 });
    expect((await readReplicationBackup(t.db)).generation).toBe(3);
  });

  it('invalidating verification blocks alerts even if the database still says delayed', async () => {
    await sql`update public.backup_control set state='delayed',stalled_since=${at(0).toISOString()}::timestamptz where singleton=true`.execute(t.db.kysely);
    await setSetting(t.db.kysely, t.db.dialect, 'backup_mail_verified', '');
    expect(await getSetting(t.db.kysely, 'backup_mail_verified')).toBe('');
    await alert(at(60 * HOUR));
    expect(deliveries).toHaveLength(3);
  });
});
