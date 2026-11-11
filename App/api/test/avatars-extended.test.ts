import type { AdminUser, SessionResponse } from '@plan/core';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AVATAR_EDGE, AVATAR_MAX_INPUT } from '../src/services/avatars.ts';
import { ADMIN, ANA, codeOf, profile, startApp, type TestApp } from './helpers.ts';

let t: TestApp;
let picture: Buffer;
const rev = (number: number) => ({ 'content-type': 'image/png', 'x-avatar-revision': String(number) });
const pwd = 'Req-u4ique-p9ssword';

beforeEach(async () => {
  t = await startApp();
  picture = await sharp({ create: { width: 333, height: 211, channels: 4, background: '#2277bb88' } }).png().toBuffer();
});
afterEach(async () => t.close());

describe('extended avatar: account ownership, concurrency and administrative access', () => {
  it('accepts a pending registration without an avatar, with no stored object', async () => {
    const response = await t.client().post('/api/auth/register', { ...profile('avatarwithout'), username: 'avatarwithout', password: pwd });
    expect(response.statusCode, response.body).toBe(202);
    const admin = await t.login(ADMIN);
    const users = await admin.ok<{ users: AdminUser[] }>(admin.get('/api/admin/users'));
    const record = users.users.find((u) => u.username === 'avatarwithout');
    expect(record).toMatchObject({ hasAvatar: false, avatarRevision: 0 });
    expect(await t.store.list(`users/${record!.uid}/avatars/`)).toHaveLength(0);
  });

  it('rejects a claimed PNG that is not decodable as PNG, without creating an account', async () => {
    const falsePng = `data:image/png;base64,${Buffer.from('not a PNG image').toString('base64')}`;
    const response = await t.client().post('/api/auth/register', { ...profile('avatarbadtype'), username: 'avatarbadtype', password: pwd, avatarData: falsePng });
    expect(response.statusCode).toBe(422);
    expect(codeOf(response)).toBe('avatar-invalid');
    const admin = await t.login(ADMIN);
    const list = await admin.ok<{ users: AdminUser[] }>(admin.get('/api/admin/users'));
    expect(list.users.find((u) => u.username === 'avatarbadtype')).toBeUndefined();
  });

  it('rejects an oversized upload and leaves the avatar revision unchanged', async () => {
    const user = await t.login(ANA);
    const oversized = Buffer.alloc(AVATAR_MAX_INPUT + 1, 0x52);
    const response = await user.put('/api/me/avatar', oversized, rev(0));
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect((await user.ok<SessionResponse>(user.get('/api/auth/me'))).user).toMatchObject({ hasAvatar: false, avatarRevision: 0 });
  });

  it('a confirmed replacement is visible from another session and returns normalized WebP', async () => {
    const first = await t.login(ANA, '192.0.2.101');
    const second = await t.login(ANA, '192.0.2.102');
    const stored = await first.ok<SessionResponse>(first.put('/api/me/avatar', picture, rev(0)));
    expect(stored.user.avatarRevision).toBe(1);
    const read = await second.get('/api/me/avatar');
    expect(read.statusCode).toBe(200);
    expect(await sharp(read.rawPayload).metadata()).toMatchObject({ format: 'webp', width: AVATAR_EDGE, height: AVATAR_EDGE });
    expect((await second.ok<SessionResponse>(second.get('/api/auth/me'))).user).toMatchObject({ hasAvatar: true, avatarRevision: 1 });
  });

  it('two competing revisions cannot both replace an avatar', async () => {
    const first = await t.login(ANA, '192.0.2.103');
    const second = await t.login(ANA, '192.0.2.104');
    const alternate = await sharp(picture).negate().png().toBuffer();
    const result = await Promise.all([first.put('/api/me/avatar', picture, rev(0)), second.put('/api/me/avatar', alternate, rev(0))]);
    expect(result.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    const current = await first.ok<SessionResponse>(first.get('/api/auth/me'));
    expect(current.user.avatarRevision).toBe(1);
    expect(await t.store.list(`users/${current.user.uid}/avatars/`)).toHaveLength(1);
    expect((await first.get('/api/me/avatar')).statusCode).toBe(200);
  });

  it('an administrator can add and remove their own avatar but another user cannot edit it', async () => {
    const admin = await t.login(ADMIN);
    const user = await t.login(ANA);
    const adminId = (await admin.ok<SessionResponse>(admin.get('/api/auth/me'))).user.id;
    const updated = await admin.ok<SessionResponse>(admin.put('/api/me/avatar', picture, rev(0)));
    expect(updated.user).toMatchObject({ role: 'admin', hasAvatar: true, avatarRevision: 1 });
    expect((await admin.get('/api/me/avatar')).statusCode).toBe(200);
    expect((await user.get(`/api/admin/users/${adminId}/avatar`)).statusCode).toBe(403);
    expect((await user.put(`/api/admin/users/${adminId}/avatar`, picture, rev(0))).statusCode).toBe(404);
    const removed = await admin.ok<SessionResponse>(admin.del('/api/me/avatar', { 'x-avatar-revision': '1' }));
    expect(removed.user).toMatchObject({ role: 'admin', hasAvatar: false, avatarRevision: 2 });
    expect((await admin.get('/api/me/avatar')).statusCode).toBe(404);
  });
});
