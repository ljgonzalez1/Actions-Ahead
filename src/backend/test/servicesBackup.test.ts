import type { MailSettingsView, MailTestResponse, SessionResponse, StoragePurgePreview, StoragePurgeResult } from '@plan/core';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BackupRetentionError, keysInSchema, S3_KEY_COLUMNS } from '../src/backup/retention.ts';
import { createAlertMail } from '../src/services/mail/adminAlerts.ts';
import { ADMIN, ANA, startApp, type Client, type TestApp } from './helpers.ts';
import { decodedMail, sinkTransport, startSmtpSink, type SmtpSink } from './smtpSink.ts';

/**
 * Integration of the services area with the backup area: the backup's alerts go through the mail
 * of the administration (AdminAlertSender port, AP2_BACKUP_CORREO · AP2_ADMIN_PERFIL), and the S3
 * purge keeps every object the backup still needs (AP2_S3_RECORTAR), avatars included.
 */

let sink: SmtpSink;
let t: TestApp;
let admin: Client;

beforeAll(async () => {
  sink = await startSmtpSink();
  t = await startApp({}, undefined, { transport: sinkTransport(sink) });
  admin = await t.login(ADMIN);
});
afterAll(async () => {
  await t.close();
  await sink.close();
});

describe('AdminAlertSender over the outbox (the backup worker uses it)', () => {
  it('is ready only with the admin’s own e-mail and mail enabled and verified; sends once per key', async () => {
    const { sender, outbox } = createAlertMail(t.cfg, t.db, t.deps.log, sinkTransport(sink));
    expect(await sender.isReady()).toBe(false);
    await expect(sender.send({ key: 'incident-1:0', subject: 'Respaldo detenido', text: 'Detenido' })).rejects.toThrow(/not enabled/);
    const v0 = await admin.ok<MailSettingsView>(admin.get('/api/admin/mail'));
    const v = await admin.ok<MailSettingsView>(
      admin.put('/api/admin/mail', { version: v0.version, enabled: true, host: 'mail.smtp2go.com', port: 2525, security: 'starttls', authUser: 'plan-app', password: 'smtp-pass-1', fromAddress: 'no-reply@plan.example.com', fromName: 'Plan' }),
    );
    const before = sink.inbox.length;
    const test = await admin.ok<MailTestResponse>(admin.post('/api/admin/mail/test', { to: 'verifica@example.com', revision: v.revision }));
    const code = /\b(\d{6})\b/.exec(decodedMail(sink.inbox[before] ?? { auth: null, from: '', to: [], data: '' }))?.[1] ?? '';
    await admin.ok(admin.post('/api/admin/mail/verify', { attemptId: test.attempt.attemptId, code }));
    // Verified, but the administrator has no e-mail yet
    expect(await sender.isReady()).toBe(false);
    await expect(sender.send({ key: 'incident-1:0', subject: 's', text: 't' })).rejects.toThrow(/no e-mail address/);
    await admin.ok<SessionResponse>(admin.put('/api/admin/profile', { email: 'jefa@example.com' }));
    expect(await sender.isReady()).toBe(true);
    await sender.send({ key: 'incident-1:0', subject: 'Respaldo detenido', text: 'El respaldo lleva 6 horas detenido.' });
    await sender.send({ key: 'incident-1:0', subject: 'Respaldo detenido', text: 'Otra vez' });
    await outbox.settle();
    const mails = sink.inbox.filter((m) => m.to.some((x) => x.includes('jefa@example.com')));
    expect(mails).toHaveLength(1);
    expect(decodedMail(mails[0] as NonNullable<(typeof mails)[0]>)).toContain('Respaldo detenido');
    expect(await t.db.kysely.selectFrom('mail_outbox').select('dedupe_key').where('dedupe_key', 'like', 'alert:backup:%').execute()).toEqual([{ dedupe_key: 'alert:backup:incident-1:0' }]);
  });
});

describe('the purge keeps what the backup needs (avatars included)', () => {
  it('the key columns of the backup list the active avatars; the purge keeps them, and deletes nothing while the backup cannot answer', async () => {
    const ana = await t.login(ANA);
    const pic = await sharp({ create: { width: 200, height: 200, channels: 3, background: '#224488' } })
      .png()
      .toBuffer();
    await ana.ok<SessionResponse>(ana.send('PUT', '/api/me/avatar', pic, { 'content-type': 'image/png' }));
    const row = await t.db.kysely.selectFrom('user_avatars as a').innerJoin('storage_objects as o', 'o.id', 'a.object_id').select(['a.object_key', 'o.object_key as catalog_key']).executeTakeFirstOrThrow();
    expect(row.object_key).toBe(row.catalog_key);
    expect(S3_KEY_COLUMNS).toContainEqual({ table: 'user_avatars', column: 'object_key' });
    expect(await keysInSchema(t.db.kysely, 'public')).toContain(row.object_key);

    // Two unreferenced objects; the backup says it still needs one of them
    const needed = await t.deps.storage.publish({ userId: null, userUid: 'A'.repeat(64), kind: 'document', data: Buffer.from('lo necesita el respaldo'), contentType: 'application/zip', ext: 'zip' });
    const free = await t.deps.storage.publish({ userId: null, userUid: 'A'.repeat(64), kind: 'document', data: Buffer.from('libre'), contentType: 'application/zip', ext: 'zip' });
    await t.db.kysely.updateTable('storage_objects').set({ state: 'review' }).where('id', 'in', [needed.id, free.id]).execute();
    const spy = vi.spyOn(t.deps.pgBackup.retention, 'listObjectKeysNeededByBackup').mockResolvedValue(new Set([needed.key]));
    try {
      const p = await admin.ok<StoragePurgePreview>(admin.post('/api/admin/storage/preview'));
      expect(p.candidates.map((c) => c.key)).toContain(free.key);
      expect(p.candidates.map((c) => c.key)).not.toContain(needed.key);
      await admin.ok<StoragePurgeResult>(admin.post('/api/admin/storage/purge', { token: p.token }));
      expect(t.store.objects.has(free.key)).toBe(false);
      expect(t.store.objects.has(needed.key)).toBe(true);
      // A restore is running (or the backup database cannot be read): nothing is deleted
      spy.mockResolvedValue(new Set());
      const p2 = await admin.ok<StoragePurgePreview>(admin.post('/api/admin/storage/preview'));
      expect(p2.candidates.map((c) => c.key)).toContain(needed.key);
      spy.mockRejectedValue(new BackupRetentionError('busy', 'A restore is running'));
      const r = await admin.ok<StoragePurgeResult>(admin.post('/api/admin/storage/purge', { token: p2.token }));
      expect(r.deleted).toBe(0);
      expect(t.store.objects.has(needed.key)).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});
