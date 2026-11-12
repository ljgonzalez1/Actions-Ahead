import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../src/config/env.ts';
import { getSetting } from '../src/db/util.ts';
import { backupMailVerified, confirmBackupMailVerification, deliverBackupAlerts, requestBackupMailVerification } from '../src/services/backupAlertMail.ts';
import { Mailer, type MailMessage } from '../src/services/mailer.ts';
import { readReplicationBackup, setReplicationBackupEnabled } from '../src/services/replicationBackup.ts';
import { ADMIN, startApp, type Client, type TestApp } from './helpers.ts';

let app: TestApp;
let admin: Client;

beforeAll(async () => {
  app = await startApp();
  admin = await app.login(ADMIN, '192.0.2.91');
});
afterAll(async () => app.close());

describe('backup control', () => {
  it('is disabled and safely unavailable when the optional backup worker was not provisioned', async () => {
    const result = await admin.ok<{ backup: { configured: boolean } }>(admin.get('/api/admin/backup'));
    expect(result.backup.configured).toBe(false);
    expect((await admin.put('/api/admin/backup', { enabled: true, generation: 1 })).statusCode).toBe(503);
  });

  it('uses generation preconditions for enable/disable, so simultaneous operators cannot overwrite a newer request', async () => {
    await sql`create table public.backup_control (singleton boolean primary key, enabled boolean not null, generation bigint not null, state text not null, last_success_at timestamptz, stalled_since timestamptz, error_code text, pending_bytes bigint, changed_at timestamptz not null)`.execute(app.db.kysely);
    await sql`insert into public.backup_control(singleton,enabled,generation,state,changed_at) values(true,true,1,'available',now())`.execute(app.db.kysely);
    const initial = await readReplicationBackup(app.db);
    expect(initial).toMatchObject({ configured: true, enabled: true, generation: 1 });
    const stopped = await setReplicationBackupEnabled(app.db, false, 1);
    expect(stopped).toMatchObject({ enabled: false, state: 'disabling', generation: 2 });
    await expect(setReplicationBackupEnabled(app.db, true, 1)).rejects.toMatchObject({ status: 409 });
    const started = await setReplicationBackupEnabled(app.db, true, 2);
    expect(started).toMatchObject({ enabled: true, state: 'initializing', generation: 3 });
    const unauthorized = app.client('192.0.2.92');
    expect((await unauthorized.get('/api/admin/backup')).statusCode).toBe(401);
  });
});

describe('backup alert email verification and at-most-once delivery', () => {
  const cfgFor = (base: ServerConfig): ServerConfig => ({ ...base, mail: {
    host: 'smtp.invalid', port: 2525, security: 'starttls', username: 'test-user', password: 'test-secret',
    from: 'no-reply@example.invalid', fromName: null, adminEmail: 'admin@example.invalid',
  } });

  it('verifies a code once, persists rejected attempts and invalidates the proof if SMTP configuration changes', async () => {
    const cfg = cfgFor(app.deps.cfg);
    let sent = '';
    const mailer = {
      send: vi.fn((msg: MailMessage) => { sent = msg.text; }),
    } as unknown as Mailer;
    await requestBackupMailVerification(app.db, cfg, app.deps.log, mailer);
    expect(await backupMailVerified(app.db, cfg)).toBe(false);
    const code = sent.match(/\b\d{8}\b/)?.[0];
    expect(code).toMatch(/^\d{8}$/);
    await expect(confirmBackupMailVerification(app.db, cfg, '99999999')).rejects.toMatchObject({ status: 400 });
    const pending = JSON.parse((await getSetting(app.db.kysely, 'backup_mail_challenge')) ?? '{}') as { remainingAttempts: number };
    expect(pending.remainingAttempts).toBe(4);
    await confirmBackupMailVerification(app.db, cfg, code!);
    expect(await backupMailVerified(app.db, cfg)).toBe(true);
    await expect(confirmBackupMailVerification(app.db, cfg, code!)).rejects.toMatchObject({ status: 400 });
    expect(await backupMailVerified(app.db, { ...cfg, mail: { ...cfg.mail!, password: 'changed-secret' } })).toBe(false);
  });

  it('claims one SMTP attempt per six-hour interval and does not email after recovery or disable', async () => {
    await sql`create table public.backup_alert_claims (episode text not null, interval_number bigint not null, claimed_at timestamptz default now(), result text default 'claimed', primary key(episode,interval_number))`.execute(app.db.kysely);
    const cfg = cfgFor(app.deps.cfg);
    // Independently verify this exact SMTP configuration for the alert test.
    let verificationMessage = '';
    const verifier = { send: (msg: MailMessage) => { verificationMessage = msg.text; } } as unknown as Mailer;
    await requestBackupMailVerification(app.db, cfg, app.deps.log, verifier);
    await confirmBackupMailVerification(app.db, cfg, verificationMessage.match(/\b\d{8}\b/)![0]);
    const start = new Date('2026-11-01T00:00:00Z');
    await sql`update public.backup_control set enabled=true,state='error',stalled_since=${start.toISOString()},last_success_at=${start.toISOString()} where singleton=true`.execute(app.db.kysely);
    const send = vi.fn(async () => ({ ok: true }));
    const mailer = { enabled: true, deliver: send } as unknown as Mailer;
    const first = new Date(start.getTime()+6*60*60_000+1);
    await Promise.all([deliverBackupAlerts(app.db,cfg,app.deps.log,mailer,first),deliverBackupAlerts(app.db,cfg,app.deps.log,mailer,first)]);
    expect(send).toHaveBeenCalledTimes(1);
    const now = new Date(start.getTime()+2*6*60*60_000+1);
    await deliverBackupAlerts(app.db,cfg,app.deps.log,mailer,now);
    expect(send).toHaveBeenCalledTimes(2);
    await deliverBackupAlerts(app.db,cfg,app.deps.log,mailer,now);
    expect(send).toHaveBeenCalledTimes(2);
    await sql`update public.backup_control set state='available',stalled_since=null where singleton=true`.execute(app.db.kysely);
    await deliverBackupAlerts(app.db,cfg,app.deps.log,mailer,new Date(now.getTime()+6*60*60_000));
    expect(send).toHaveBeenCalledTimes(2);
    await sql`update public.backup_control set enabled=false,state='disabled',stalled_since=${start.toISOString()} where singleton=true`.execute(app.db.kysely);
    await deliverBackupAlerts(app.db,cfg,app.deps.log,mailer,new Date(now.getTime()+12*60*60_000));
    expect(send).toHaveBeenCalledTimes(2);
  });
});
