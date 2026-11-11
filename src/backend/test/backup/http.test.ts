import type { BackupStatus, BackupTaskResponse } from '@plan/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { lowerBarrier, raiseBarrier } from '../../src/services/maintenance.ts';
import { ADMIN, ANA, codeOf, startApp, type TestApp } from '../helpers.ts';

// Two embedded databases per test: generous limits when the machine is busy
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

/** AP2_BACKUP_* through the HTTP API: the admin routes and the write barrier every replica respects */

const BACKUP_ENV = { BACKUP_DB_HOST: 'backup-db', BACKUP_DB_NAME: 'plan_backup' };

let t: TestApp;
afterEach(async () => {
  await t?.close();
});

const future = () => new Date(Date.now() + 60_000).toISOString();

describe('AP2_BACKUP_TOGGLE · admin routes', () => {
  it('without BACKUP_* the panel says the feature is unavailable and nothing can be started', async () => {
    t = await startApp();
    const admin = await t.login(ADMIN);
    const st = await admin.ok<BackupStatus>(admin.get('/api/admin/backup'));
    expect(st).toMatchObject({ configured: false, health: 'unavailable', target: null, restore: { allowed: false, reason: 'unavailable' } });
    const r = await admin.post('/api/admin/backup/enable', { confirmTarget: 'plan_backup' });
    expect(r.statusCode).toBe(409);
    expect(codeOf(r)).toBe('backup-unavailable');
  });

  it('is for the administrator only; turning on needs the typed name and is idempotent; turning off too', async () => {
    t = await startApp(BACKUP_ENV);
    const ana = await t.login(ANA);
    expect((await ana.get('/api/admin/backup')).statusCode).toBe(403);
    expect((await ana.post('/api/admin/backup/enable', { confirmTarget: 'plan_backup' })).statusCode).toBe(403);
    const admin = await t.login(ADMIN);
    const st = await admin.ok<BackupStatus>(admin.get('/api/admin/backup'));
    expect(st).toMatchObject({ configured: true, mode: 'disabled', health: 'disabled', target: 'backup-db:5432/plan_backup', targetName: 'plan_backup', settings: { debounceMs: 5000, maxWaitMs: null, alertIntervalH: 6 } });
    expect(st.worker.alive).toBe(false);
    const wrong = await admin.post('/api/admin/backup/enable', { confirmTarget: 'plan' });
    expect(wrong.statusCode).toBe(400);
    expect(codeOf(wrong)).toBe('backup-confirm');
    expect((await admin.post('/api/admin/backup/enable', [])).statusCode).toBe(400);
    const a = await admin.ok<BackupTaskResponse>(admin.post('/api/admin/backup/enable', { confirmTarget: 'plan_backup' }));
    const b = await admin.ok<BackupTaskResponse>(admin.post('/api/admin/backup/enable', { confirmTarget: 'plan_backup' }));
    expect(a.task?.id).toBeTruthy();
    expect(b.task?.id).toBe(a.task?.id);
    expect(b.status.mode).toBe('rebuilding');
    const preview = await admin.get('/api/admin/backup/restore/preview');
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({ allowed: false, reason: 'rebuilding' });
    const restore = await admin.post('/api/admin/backup/restore', { point: { generation: 0, seq: 0 }, acknowledgeLoss: true });
    expect(codeOf(restore)).toBe('backup-conflict');
    const off = await admin.ok<BackupTaskResponse>(admin.post('/api/admin/backup/disable'));
    expect(off.status).toMatchObject({ mode: 'disabled', task: { status: 'cancelled' } });
    expect((await admin.post('/api/admin/backup/disable')).statusCode).toBe(200);
    const audit = await admin.ok<{ entries: Array<{ action: string }> }>(admin.get('/api/admin/audit'));
    expect(audit.entries.map((e) => e.action)).toEqual(expect.arrayContaining(['backup-enable', 'backup-disable']));
  });
});

describe('AP2_BACKUP_RESTAURAR · write barrier on the API write path', () => {
  it('every write is answered 503 «maintenance» with Retry-After while the barrier is up; reads and the panel keep working', async () => {
    t = await startApp(BACKUP_ENV);
    const ana = await t.login(ANA);
    const admin = await t.login(ADMIN);
    expect((await ana.post('/api/notes', { body: 'antes' })).statusCode).toBe(200);
    await raiseBarrier(t.db.kysely, 'task-1', new Date().toISOString(), future(), 30);
    t.deps.maintenance.invalidate();
    const w = await ana.post('/api/notes', { body: 'durante' });
    expect(w.statusCode).toBe(503);
    expect(w.headers['retry-after']).toBe('30');
    expect(w.json()).toMatchObject({ error: { code: 'maintenance', params: { retryMs: 30_000 } } });
    // Also a change sent with X-Op-Id, and a sign-in (it writes the time of the sign-in)
    expect(codeOf(await ana.post('/api/notes', { body: 'op' }, { 'x-op-id': 'op-0123456789abcdef' }))).toBe('maintenance');
    expect(codeOf(await t.client().post('/api/auth/login', ANA))).toBe('maintenance');
    // Reads still work
    const list = await ana.get('/api/notes');
    expect(list.statusCode).toBe(200);
    expect((list.json() as { notes: unknown[] }).notes).toHaveLength(1);
    // The panel works and says so
    const st = await admin.ok<BackupStatus>(admin.get('/api/admin/backup'));
    expect(st.maintenance.active).toBe(true);
    expect((await admin.post('/api/admin/backup/disable')).statusCode).toBe(200);
    // Down again: writes pass
    await lowerBarrier(t.db.kysely);
    t.deps.maintenance.invalidate();
    expect((await ana.post('/api/notes', { body: 'después' })).statusCode).toBe(200);
  });

  it('an expired barrier (a restore that died) does not block writes', async () => {
    t = await startApp(BACKUP_ENV);
    const ana = await t.login(ANA);
    await raiseBarrier(t.db.kysely, 'task-1', new Date(Date.now() - 120_000).toISOString(), new Date(Date.now() - 1000).toISOString(), 30);
    t.deps.maintenance.invalidate();
    expect((await ana.post('/api/notes', { body: 'ok' })).statusCode).toBe(200);
  });

  it('a write refused by the database at commit (SQLSTATE PM503) is answered the same way', async () => {
    t = await startApp(BACKUP_ENV, (app) => {
      app.post('/api/test/pm503', async () => {
        throw Object.assign(new Error('Writes are paused while the database is restored'), { code: 'PM503' });
      });
    });
    const ana = await t.login(ANA);
    const r = await ana.post('/api/test/pm503', {});
    expect(r.statusCode).toBe(503);
    expect(r.headers['retry-after']).toBe('30');
    expect(codeOf(r)).toBe('maintenance');
  });
});
