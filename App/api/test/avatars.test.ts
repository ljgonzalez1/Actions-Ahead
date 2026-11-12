import type { AdminUser, SessionResponse } from '@plan/core';
import { passwordProblems } from '@plan/core/policy';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, ANA, codeOf, profile, startApp, type TestApp } from './helpers.ts';
import { AVATAR_EDGE, AVATAR_ORPHAN_GRACE_MS, AVATAR_PENDING_DAYS } from '../src/services/avatars.ts';

let t: TestApp;
let png: Buffer;
let jpg: Buffer;
let pngUrl: string;
const headers = (rev: number) => ({ 'content-type': 'image/png', 'x-avatar-revision': String(rev) });
const owned = (uid: string) => `users/${uid}/avatars/`;
/** Valid registration password: two nonadjacent digits (p4ss-w0rd), not an administrator bypass. */
const REQUEST_PASSWORD = 'Avatar-p4ss-w0rd';
/** Previously used by these tests: invalid because all five digits are adjacent. */
const INVALID_PASSWORD_FIXTURE = 'Avatar-pass12345';

beforeAll(async () => {
  t = await startApp();
  png = await sharp({ create: { width: 512, height: 400, channels: 3, background: '#5599cc' } }).png().toBuffer();
  jpg = await sharp({ create: { width: 280, height: 300, channels: 3, background: '#226633' } }).jpeg().toBuffer();
  pngUrl = `data:image/png;base64,${png.toString('base64')}`;
});
afterAll(async () => t.close());

async function pending(username: string, n: number, avatarData = pngUrl) {
  const c = t.client(`10.44.1.${n}`);
  const r = await c.post('/api/auth/register', { ...profile(`avatar${n}`), username, password: REQUEST_PASSWORD, avatarData });
  expect(r.statusCode, r.body).toBe(202);
  const admin = await t.login(ADMIN);
  const found = (await admin.ok<{ users: AdminUser[] }>(admin.get('/api/admin/users'))).users.find((u) => u.username === username)!;
  return { c, admin, found };
}

describe('account request avatars', () => {
  it('uses a registration password that meets the shared policy', () => {
    expect(passwordProblems(REQUEST_PASSWORD)).toEqual([]);
    expect(passwordProblems(INVALID_PASSWORD_FIXTURE)).toContain('digits');
  });

  it('rejects a weak password before uploading an avatar or creating a pending account', async () => {
    const c = t.client('10.44.1.5');
    const before = (await t.store.list('users/')).map((o) => o.key).sort();
    const response = await c.post('/api/auth/register', {
      ...profile('weakavatar'), username: 'weakavatar', password: INVALID_PASSWORD_FIXTURE, avatarData: pngUrl,
    });
    expect(response.statusCode).toBe(422);
    expect(codeOf(response)).toBe('password-policy');
    expect((await t.store.list('users/')).map((o) => o.key).sort()).toEqual(before);
    const admin = await t.login(ADMIN);
    const users = (await admin.ok<{ users: AdminUser[] }>(admin.get('/api/admin/users'))).users;
    expect(users.some((u) => u.username === 'weakavatar')).toBe(false);
  });

  it('keeps a normalized private avatar on the pending request and through approval', async () => {
    const { c, admin, found } = await pending('avatarrequest', 1);
    expect(found.hasAvatar).toBe(true);
    expect(found.avatarRevision).toBe(0);
    const denied = await c.get(`/api/admin/users/${found.id}/avatar`);
    expect(denied.statusCode).toBe(401);
    const before = await admin.get(`/api/admin/users/${found.id}/avatar`);
    expect(before.statusCode).toBe(200);
    expect(before.headers['content-type']).toContain('image/webp');
    expect(before.headers['cache-control']).toBe('private, no-store');
    const info = await sharp(before.rawPayload).metadata();
    expect(info).toMatchObject({ format: 'webp', width: AVATAR_EDGE, height: AVATAR_EDGE });
    const approved = await admin.ok<{ user: AdminUser }>(admin.post(`/api/admin/users/${found.id}/approve`));
    expect(approved.user.hasAvatar).toBe(true);
    const account = await t.login({ username: 'avatarrequest', password: REQUEST_PASSWORD });
    const current = await account.get('/api/me/avatar');
    expect(current.statusCode).toBe(200);
    expect(current.rawPayload.equals(before.rawPayload)).toBe(true);
  });

  it('rejects images with unsupported content and does not create a pending user', async () => {
    const c = t.client('10.44.1.2');
    const bad = await c.post('/api/auth/register', { ...profile('invalidavatar'), username: 'invalidavatar', password: REQUEST_PASSWORD, avatarData: 'data:image/svg+xml;base64,PHN2Zz4=' });
    expect(bad.statusCode, bad.body).toBe(422);
    expect(codeOf(bad)).toBe('avatar-invalid');
    const admin = await t.login(ADMIN);
    const users = (await admin.ok<{ users: AdminUser[] }>(admin.get('/api/admin/users'))).users;
    expect(users.find((u) => u.username === 'invalidavatar')).toBeUndefined();
  });

  it('deletes rejected request objects with the account prefix', async () => {
    const { admin, found } = await pending('rejectedavatar', 3);
    expect((await t.store.list(owned(found.uid))).length).toBe(1);
    expect((await admin.del(`/api/admin/users/${found.id}`)).statusCode).toBe(204);
    expect(await t.store.list(owned(found.uid))).toHaveLength(0);
  });

  it('expires unapproved requests and deletes their avatar without affecting approved accounts', async () => {
    const { found } = await pending('expiredavatar', 4);
    await t.db.kysely.updateTable('users').set({ created_at: '2001-01-01T00:00:00.000Z' }).where('id', '=', found.id).execute();
    const count = await t.deps.accounts.expireRequests(Date.now() + AVATAR_PENDING_DAYS * 1000);
    expect(count).toBeGreaterThan(0);
    expect(await t.store.list(owned(found.uid))).toHaveLength(0);
    expect(await t.db.kysely.selectFrom('users').select('id').where('id', '=', found.id).executeTakeFirst()).toBeUndefined();
    expect(await t.db.kysely.selectFrom('users').select('id').where('username', '=', ANA.username).executeTakeFirst()).toBeDefined();
  });
});

describe('profile avatar CAS replacement', () => {
  it('uploads, verifies, replaces and removes while increasing revisions', async () => {
    const user = await t.login(ANA);
    const initial = await user.ok<SessionResponse>(user.get('/api/auth/me'));
    expect(initial.user.avatarRevision).toBe(0);
    const first = await user.ok<SessionResponse>(user.put('/api/me/avatar', png, headers(0)));
    expect(first.user).toMatchObject({ hasAvatar: true, avatarRevision: 1 });
    const afterFirst = await t.store.list(owned(first.user.uid));
    expect(afterFirst).toHaveLength(1);
    const second = await user.ok<SessionResponse>(user.put('/api/me/avatar', jpg, { 'content-type': 'image/jpeg', 'x-avatar-revision': '1' }));
    expect(second.user.avatarRevision).toBe(2);
    const next = await t.store.list(owned(first.user.uid));
    expect(next).toHaveLength(1);
    expect(next[0]?.key).not.toBe(afterFirst[0]?.key);
    const removed = await user.ok<SessionResponse>(user.del('/api/me/avatar', { 'x-avatar-revision': '2' }));
    expect(removed.user).toMatchObject({ hasAvatar: false, avatarRevision: 3 });
    expect((await user.get('/api/me/avatar')).statusCode).toBe(404);
    expect(await t.store.list(owned(first.user.uid))).toHaveLength(0);
  });

  it('rejects stale revisions and leaves the current photo unchanged', async () => {
    const user = await t.login(ANA);
    const first = await user.ok<SessionResponse>(user.put('/api/me/avatar', png, headers(3)));
    expect(first.user.avatarRevision).toBe(4);
    const old = (await user.get('/api/me/avatar')).rawPayload;
    const stale = await user.put('/api/me/avatar', jpg, { 'content-type': 'image/jpeg', 'x-avatar-revision': '3' });
    expect(stale.statusCode).toBe(409);
    expect(codeOf(stale)).toBe('avatar-conflict');
    expect((await user.get('/api/me/avatar')).rawPayload.equals(old)).toBe(true);
    expect(await t.store.list(owned(first.user.uid))).toHaveLength(1);
  });

  it('prevents a failed upload from replacing the previous object', async () => {
    const user = await t.login(ANA);
    const before = (await user.get('/api/me/avatar')).rawPayload;
    const revision = (await user.ok<SessionResponse>(user.get('/api/auth/me'))).user.avatarRevision;
    const original = t.store.get.bind(t.store);
    t.store.get = async (key) => key.includes('/avatars/') ? null : original(key);
    try {
      const failure = await user.put('/api/me/avatar', jpg, { 'content-type': 'image/jpeg', 'x-avatar-revision': String(revision) });
      expect(failure.statusCode).toBe(500);
    } finally {
      t.store.get = original;
    }
    expect((await user.get('/api/me/avatar')).rawPayload.equals(before)).toBe(true);
    expect((await user.ok<SessionResponse>(user.get('/api/auth/me'))).user.avatarRevision).toBe(revision);
  });

  it('reclaims old failed-upload objects but not currently referenced ones', async () => {
    const user = await t.login(ANA);
    const uid = (await user.ok<SessionResponse>(user.get('/api/auth/me'))).user.uid;
    const orphan = `${owned(uid)}old-unreferenced.webp`;
    const live = (await t.store.list(owned(uid)))[0]?.key;
    await t.store.put(orphan, Buffer.from('orphan'), 'image/webp');
    t.store.objects.get(orphan)!.at = new Date(Date.now() - AVATAR_ORPHAN_GRACE_MS - 1000).toISOString();
    if (live) t.store.objects.get(live)!.at = new Date(Date.now() - AVATAR_ORPHAN_GRACE_MS - 1000).toISOString();
    expect(await t.deps.avatars.pruneOrphans()).toBeGreaterThanOrEqual(1);
    expect(await t.store.get(orphan)).toBeNull();
    if (live) expect(await t.store.get(live)).not.toBeNull();
  });

  it('never permits unsigned, missing or fractional avatar revisions', async () => {
    const user = await t.login(ANA);
    for (const revision of [undefined, '', '1.5', '-1', 'abc']) {
      const h: Record<string, string> = { 'content-type': 'image/png' };
      if (revision !== undefined) h['x-avatar-revision'] = revision;
      const r = await user.put('/api/me/avatar', png, h);
      expect(r.statusCode).toBe(400);
    }
  });
});
