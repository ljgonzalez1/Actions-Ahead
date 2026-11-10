import { AVATAR } from '@plan/config';
import type { AdminUser, SessionResponse } from '@plan/core';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ADMIN, ANA, profile, startApp, type TestApp } from './helpers.ts';

let app: TestApp;
let red: string;
let blue: string;

async function png(background: string): Promise<string> {
  const image = await sharp({ create: { width: 400, height: 300, channels: 3, background } }).png().toBuffer();
  return image.toString('base64');
}

beforeAll(async () => {
  [red, blue] = await Promise.all([png('red'), png('blue')]);
  app = await startApp();
});
afterAll(async () => app.close());

describe('account photos', () => {
  it('validates content and keeps a registration photo across approval', async () => {
    const applicant = app.client();
    const details = { ...profile('photo'), username: 'photouser', password: 'Photo-p4ssw0rd-234' };
    const invalid = await applicant.post('/api/auth/register', { ...details, avatar: Buffer.from('<svg>fake photo</svg>').toString('base64') });
    expect(invalid.statusCode).toBe(422);
    expect((await applicant.post('/api/auth/register', { ...details, avatar: red })).statusCode).toBe(202);
    expect((await applicant.get('/api/me/avatar')).statusCode).toBe(401);
    const admin = await app.login(ADMIN);
    const { users } = await admin.ok<{ users: AdminUser[] }>(admin.get('/api/admin/users'));
    const account = users.find((u) => u.username === details.username)!;
    expect(account.status).toBe('pending');
    expect(account.profile.avatarVersion).toMatch(/^[a-f0-9]{64}$/);
    const route = `/api/admin/users/${account.id}/avatar`;
    const ordinary = await app.login(ANA);
    expect((await ordinary.get(route)).statusCode).toBe(403);
    const stored = await admin.get(route);
    expect(stored.statusCode).toBe(200);
    expect(stored.headers['content-type']).toBe(AVATAR.mime);
    expect(stored.headers['cache-control']).toBe('private, no-store');
    expect(await sharp(stored.rawPayload).metadata()).toMatchObject({ format: 'webp', width: AVATAR.maxSide, height: AVATAR.maxSide });
    const [key] = [...app.store.objects.keys()].filter((name) => name.startsWith(`users/${account.uid}/`));
    expect(key).toMatch(/\/avatars\/[a-f0-9]{64}-\d+-[A-Za-z0-9]{64}\.webp$/);
    await admin.ok(admin.post(`/api/admin/users/${account.id}/approve`));
    const owner = await app.login(details);
    expect((await owner.get('/api/me/avatar')).rawPayload).toEqual(stored.rawPayload);
  });

  it('preserves the confirmed administrator photo and identity after a storage failure', async () => {
    const admin = await app.login(ADMIN);
    const { user: original } = await admin.ok<SessionResponse>(admin.get('/api/auth/me'));
    const fields = { ...profile('admin'), avatar: red, avatarVersion: null };
    const { user: saved } = await admin.ok<SessionResponse>(admin.put('/api/me/profile', fields));
    expect(saved).toMatchObject({ uid: original.uid, role: 'admin', username: original.username, profile: { email: fields.email, phone: fields.phone } });
    const image = await admin.get('/api/me/avatar');
    const write = vi.spyOn(app.store, 'create').mockRejectedValueOnce(new Error('storage down'));
    try {
      expect((await admin.put('/api/me/profile', { ...fields, avatar: blue, avatarVersion: saved.profile.avatarVersion, firstNames: 'Changed' })).statusCode).toBe(503);
    } finally {
      write.mockRestore();
    }
    const { user: after } = await admin.ok<SessionResponse>(admin.get('/api/auth/me'));
    expect(after.profile).toEqual(saved.profile);
    expect((await admin.get('/api/me/avatar')).rawPayload).toEqual(image.rawPayload);
    expect(await app.deps.smtp.adminEmail()).toBe(fields.email);
    const { user: removed } = await admin.ok<SessionResponse>(admin.put('/api/me/profile', { ...fields, avatar: null, avatarVersion: saved.profile.avatarVersion }));
    expect(removed.profile.avatarVersion).toBeUndefined();
    expect((await admin.get('/api/me/avatar')).statusCode).toBe(404);
  });

  it('lets one concurrent replacement win and reclaims only unreferenced objects', async () => {
    const first = await app.login(ANA);
    const second = await app.login(ANA);
    const fields = profile('ana');
    const { user: saved } = await first.ok<SessionResponse>(first.put('/api/me/profile', { ...fields, avatar: red, avatarVersion: null }));
    const old = await app.db.kysely.selectFrom('users').select('avatar_key').where('uid', '=', saved.uid).executeTakeFirstOrThrow();
    const avatarVersion = saved.profile.avatarVersion;
    const responses = await Promise.all([
      first.put('/api/me/profile', { ...fields, avatar: blue, avatarVersion }),
      second.put('/api/me/profile', { ...fields, avatar: red, avatarVersion }),
    ]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const current = await app.db.kysely.selectFrom('users').select('avatar_key').where('uid', '=', saved.uid).executeTakeFirstOrThrow();
    expect(current.avatar_key).not.toBe(old.avatar_key);
    expect(app.store.objects.has(current.avatar_key!)).toBe(true);
    expect(app.store.objects.has(old.avatar_key!)).toBe(true);
    await app.db.kysely.updateTable('avatar_objects').set({ retire_after: '2000-01-01T00:00:00.000Z' })
      .where('owner_uid', '=', saved.uid).where('retire_after', 'is not', null).execute();
    await app.deps.avatars.collect();
    expect(app.store.objects.has(old.avatar_key!)).toBe(false);
    expect(app.store.objects.has(current.avatar_key!)).toBe(true);
    expect((await second.get('/api/me/avatar')).statusCode).toBe(200);
  });
});
