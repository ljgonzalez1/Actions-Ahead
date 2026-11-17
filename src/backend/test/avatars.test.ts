import { AVATAR, FORMAT_VERSION } from '@plan/config';
import { resolveAvatarCrop, type AdminUser, type RegistrationAvatarResponse, type SessionResponse } from '@plan/core';
import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { processAvatar } from '../src/services/avatars.ts';
import { StorageError } from '../src/services/storage/objectStore.ts';
import { ADMIN, ANA, type Client, codeOf, mailReady, profile, startApp, type TestApp } from './helpers.ts';

/**
 * REQ_AVATAR_UPLOAD, REQ_AVATAR_SIGNUP, REQ_AVATAR_SETTINGS, REQ_AVATAR_REPLACE: profile pictures,
 * checked by their content on the server, oriented, cropped as previewed, compact WebP without
 * metadata; replaced safely (the old one is kept on any failure); for requests for an account too.
 * Real devices (camera pictures from phones) are NOT exercised here (not verified).
 */

let t: TestApp;
let ana: Client;
let admin: Client;
/** Another account for the replacements (avatar changes are limited per account and minute) */
let carmen: Client;
const CARMEN = { username: 'carmen', password: 'Carmen-p4ss-w0rd' };
let clock = Date.parse('2026-11-09T15:00:00.000Z');
const now = () => clock;

/** A picture: left half red, right half blue (to see crops and rotations) */
const halves = (w: number, h: number) =>
  sharp({ create: { width: w, height: h, channels: 3, background: '#ff0000' } })
    .composite([{ input: { create: { width: Math.floor(w / 2), height: h, channels: 3, background: '#0000ff' } }, left: Math.ceil(w / 2), top: 0 }])
    .png()
    .toBuffer();
const solid = (w: number, h: number, color: string) =>
  sharp({ create: { width: w, height: h, channels: 3, background: color } })
    .png()
    .toBuffer();
/** The colour in the middle of a stored avatar */
async function centre(data: Buffer): Promise<[number, number, number]> {
  const { data: px, info } = await sharp(data).raw().toBuffer({ resolveWithObject: true });
  const i = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels;
  return [px[i] ?? 0, px[i + 1] ?? 0, px[i + 2] ?? 0];
}
const isBlue = ([r, , b]: [number, number, number]) => b > 180 && r < 80;
const isRed = ([r, , b]: [number, number, number]) => r > 180 && b < 80;

const putAvatar = (c: Client, data: Buffer, query = '', type = 'image/png') => c.send('PUT', `/api/me/avatar${query}`, data, { 'content-type': type });
const avatarObjects = (userUid: string) => [...t.store.objects.keys()].filter((k) => k.startsWith(`users/${userUid}/avatars/`));

beforeAll(async () => {
  t = await startApp({}, undefined, { now });
  await mailReady(t);
  ana = await t.login(ANA);
  admin = await t.login(ADMIN);
  await admin.ok(admin.post('/api/admin/users', CARMEN));
  carmen = await t.login(CARMEN);
}, 60_000);
afterAll(async () => t.close());

describe('REQ_AVATAR_UPLOAD · checked by content, oriented, cropped, compact WebP without metadata', () => {
  it('stores a square WebP of AVATAR.sizePx without EXIF/GPS, cropped where the preview said', async () => {
    const withExif = await sharp(await halves(800, 400))
      .jpeg()
      .withMetadata({ exif: { IFD0: { Copyright: 'secreto', Artist: 'Ana' } } })
      .toBuffer();
    expect((await sharp(withExif).metadata()).exif).toBeDefined();
    // The right square of the picture (blue)
    const r = await ana.ok<SessionResponse>(putAvatar(ana, withExif, '?x=0.5&y=0&size=1', 'image/jpeg'));
    expect(r.user.avatar).toEqual({ rev: 1, url: '/api/me/avatar?v=1' });
    const img = await ana.get('/api/me/avatar?v=1');
    expect(img.headers['content-type']).toBe('image/webp');
    expect(String(img.headers['cache-control'])).toContain('immutable');
    const meta = await sharp(img.rawPayload).metadata();
    expect(meta).toMatchObject({ format: 'webp', width: AVATAR.sizePx, height: AVATAR.sizePx });
    expect(meta.exif).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(isBlue(await centre(img.rawPayload))).toBe(true);
    expect(img.rawPayload.length).toBeLessThan(40_000);
  });

  it('applies the orientation the camera wrote before cropping (the preview of the browser shows it turned too)', async () => {
    // 200 × 100 red|blue, written with orientation 6 (turn 90° clockwise): shown 100 × 200, red on top, blue below
    const turned = await sharp(await halves(200, 100))
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const r = await ana.ok<SessionResponse>(putAvatar(ana, turned, '?x=0&y=0.5&size=1', 'image/jpeg'));
    expect(r.user.avatar?.rev).toBe(2);
    expect(isBlue(await centre((await ana.get('/api/me/avatar')).rawPayload))).toBe(true);
    // Without rotation that crop would have been the red top-left square
    const r2 = await ana.ok<SessionResponse>(putAvatar(ana, turned, '?x=0&y=0&size=1', 'image/jpeg'));
    expect(isRed(await centre((await ana.get(r2.user.avatar?.url ?? '')).rawPayload))).toBe(true);
  });

  it('refuses what is not a picture (whatever its name or type), too small, too large or with too many pixels', async () => {
    const fake = await putAvatar(ana, Buffer.from('this is text pretending to be a PNG'), '', 'image/png');
    expect(fake.statusCode).toBe(422);
    expect(codeOf(fake)).toBe('avatar-invalid');
    const svg = await putAvatar(ana, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><script>alert(1)</script></svg>'), '', 'image/svg+xml');
    expect(codeOf(svg)).toBe('avatar-invalid');
    const tiny = await putAvatar(ana, await solid(AVATAR.minSidePx - 1, 200, '#00ff00'));
    expect(tiny.json()).toMatchObject({ error: { code: 'avatar-too-small', params: { min: AVATAR.minSidePx } } });
    // Exactly the smallest side is fine
    expect((await putAvatar(ana, await solid(AVATAR.minSidePx, AVATAR.minSidePx, '#00ff00'))).statusCode).toBe(200);
    const huge = await putAvatar(ana, Buffer.alloc(AVATAR.maxInputBytes + 1, 1));
    expect(huge.statusCode).toBe(413);
    // A PNG header that claims 10 000 × 10 000 pixels (a decompression bomb) is refused before decoding
    const png = Buffer.from(await solid(1, 1, '#000000'));
    png.writeUInt32BE(10_000, 16);
    png.writeUInt32BE(10_000, 20);
    png.writeUInt32BE(crc32(png.subarray(12, 29)) >>> 0, 29);
    expect(codeOf(await putAvatar(ana, png))).toBe('avatar-too-large');
    // A crop that is not one
    expect(codeOf(await putAvatar(ana, await solid(200, 200, '#00ff00'), '?x=2&y=0&size=1'))).toBe('invalid-body');
    expect(codeOf(await putAvatar(ana, Buffer.alloc(0)))).toBe('upload-empty');
  });

  it('the crop of the server is exactly the one of the preview (shared function), clamped inside the picture', async () => {
    expect(resolveAvatarCrop(800, 400, null)).toEqual({ left: 200, top: 0, side: 400 });
    expect(resolveAvatarCrop(800, 400, { x: 0.9, y: 0.9, size: 1 })).toEqual({ left: 400, top: 0, side: 400 });
    expect(resolveAvatarCrop(400, 800, { x: 0, y: 0.25, size: 0.5 })).toEqual({ left: 0, top: 200, side: 200 });
    // Never smaller than the minimum fraction
    expect(resolveAvatarCrop(1000, 1000, { x: 0, y: 0, size: 0.001 }).side).toBe(AVATAR.minCropFraction * 1000);
    const out = await processAvatar(await halves(800, 400), { x: 0, y: 0, size: 1 });
    expect(isRed(await centre(out.data))).toBe(true);
  });
});

describe('REQ_AVATAR_SETTINGS · REQ_AVATAR_REPLACE · replace and remove safely', () => {
  it('a new avatar replaces the old one: one active avatar, the old object deleted, the URL changes', async () => {
    const me = await t.deps.accounts.byUsername(CARMEN.username);
    const before = await carmen.ok<SessionResponse>(carmen.get('/api/auth/me'));
    const r = await carmen.ok<SessionResponse>(putAvatar(carmen, await solid(300, 300, '#ffaa00'), `?rev=${before.user.avatar?.rev ?? 0}`));
    expect(r.user.avatar?.rev).toBe((before.user.avatar?.rev ?? 0) + 1);
    expect(r.user.avatar?.url).not.toBe(before.user.avatar?.url);
    expect(avatarObjects(me?.uid ?? '')).toHaveLength(1);
    expect(
      await t.db.kysely
        .selectFrom('user_avatars')
        .selectAll()
        .where('user_id', '=', me?.id ?? 0)
        .execute(),
    ).toHaveLength(1);
    // Other devices see it after a reload
    const tablet = await t.login(CARMEN);
    expect((await tablet.ok<SessionResponse>(tablet.get('/api/auth/me'))).user.avatar?.rev).toBe(r.user.avatar?.rev);
    // A screen that shows an older revision is told (the other change is not lost)
    const stale = await putAvatar(carmen, await solid(300, 300, '#00ffaa'), `?rev=${before.user.avatar?.rev ?? 0}`);
    expect(stale.statusCode).toBe(409);
    expect(codeOf(stale)).toBe('avatar-conflict');
    expect(avatarObjects(me?.uid ?? '')).toHaveLength(1);
  });

  it('a failure of the store while uploading, or while deleting the old one, keeps a valid avatar', async () => {
    const me = await t.deps.accounts.byUsername(CARMEN.username);
    const cur = (await carmen.ok<SessionResponse>(carmen.get('/api/auth/me'))).user.avatar;
    const shown = (await carmen.get('/api/me/avatar')).rawPayload;
    t.store.injectFault('put', new StorageError('unavailable', 'answered 503', 503));
    const failed = await putAvatar(carmen, await solid(300, 300, '#123456'));
    expect(failed.statusCode).toBe(503);
    expect(codeOf(failed)).toBe('storage-unavailable');
    expect((await carmen.ok<SessionResponse>(carmen.get('/api/auth/me'))).user.avatar).toEqual(cur);
    expect(Buffer.compare((await carmen.get('/api/me/avatar')).rawPayload, shown)).toBe(0);
    // The new one is in, the old one cannot be deleted now: it stays queued and goes later
    t.store.injectFault('delete', new StorageError('unavailable', 'connection reset'));
    const ok = await carmen.ok<SessionResponse>(putAvatar(carmen, await solid(300, 300, '#654321')));
    expect(ok.user.avatar?.rev).toBe((cur?.rev ?? 0) + 1);
    expect(avatarObjects(me?.uid ?? '')).toHaveLength(2);
    const pending = await t.db.kysely.selectFrom('storage_deletions').select(['id', 'status', 'reason']).where('reason', '=', 'avatar-replaced').where('status', '=', 'pending').execute();
    expect(pending.length).toBeGreaterThanOrEqual(1);
    clock += 24 * 3_600_000;
    try {
      await t.deps.storage.processDeletions();
    } finally {
      clock = Date.parse('2026-11-09T15:00:00.000Z');
    }
    expect(avatarObjects(me?.uid ?? '')).toHaveLength(1);
  });

  it('two replacements at the same time: both end, the last one is the avatar, no object is left behind', async () => {
    const me = await t.deps.accounts.byUsername(CARMEN.username);
    const rev = (await carmen.ok<SessionResponse>(carmen.get('/api/auth/me'))).user.avatar?.rev ?? 0;
    const [a, b] = await Promise.all([carmen.ok<SessionResponse>(putAvatar(carmen, await solid(300, 300, '#aa0000'))), carmen.ok<SessionResponse>(putAvatar(carmen, await solid(300, 300, '#00aa00')))]);
    expect([a.user.avatar?.rev, b.user.avatar?.rev].sort()).toEqual([rev + 1, rev + 2]);
    expect(avatarObjects(me?.uid ?? '')).toHaveLength(1);
    const row = await t.db.kysely
      .selectFrom('user_avatars')
      .select(['rev', 'object_id'])
      .where('user_id', '=', me?.id ?? 0)
      .executeTakeFirstOrThrow();
    expect(row.rev).toBe(rev + 2);
    const active = await t.db.kysely.selectFrom('storage_objects').select(['object_key', 'state']).where('id', '=', Number(row.object_id)).executeTakeFirstOrThrow();
    expect(active.state).toBe('available');
    expect(t.store.objects.has(active.object_key)).toBe(true);
  });

  it('removing it deletes the object; the administrator follows the same flow for its own avatar', async () => {
    const me = await t.deps.accounts.byUsername(CARMEN.username);
    const r = await carmen.ok<SessionResponse>(carmen.del('/api/me/avatar'));
    expect(r.user.avatar).toBeNull();
    expect(avatarObjects(me?.uid ?? '')).toHaveLength(0);
    expect(codeOf(await carmen.get('/api/me/avatar'))).toBe('avatar-missing');
    // Removing nothing changes nothing
    expect((await carmen.ok<SessionResponse>(carmen.del('/api/me/avatar'))).user.avatar).toBeNull();
    // A screen without an avatar sends «rev=0»: it agrees with a removed one (whatever its revision)
    const back = await carmen.ok<SessionResponse>(putAvatar(carmen, await solid(300, 300, '#00ccff'), '?rev=0'));
    expect(back.user.avatar?.rev).toBeGreaterThan(1);
    expect(codeOf(await putAvatar(carmen, await solid(300, 300, '#00ccff'), '?rev=0'))).toBe('avatar-conflict');
    await carmen.ok(carmen.del(`/api/me/avatar?rev=${back.user.avatar?.rev ?? 0}`));
    const boss = await t.deps.accounts.byUsername(ADMIN.username);
    const a = await admin.ok<SessionResponse>(putAvatar(admin, await solid(400, 300, '#3355ff')));
    expect(a.user.avatar?.rev).toBe(1);
    await admin.ok<SessionResponse>(putAvatar(admin, await solid(400, 300, '#ff5533')));
    expect(avatarObjects(boss?.uid ?? '')).toHaveLength(1);
  });
});

describe('REQ_AVATAR_SIGNUP · a picture with the request for an account', () => {
  const uploadForRequest = (c: Client, data: Buffer, query = '') => c.send('POST', `/api/auth/register/avatar${query}`, data, { 'content-type': 'image/png' });

  it('is uploaded first (one-use token), bound to the request, kept by the approval; the administration sees it', async () => {
    const c = t.client(`1${FORMAT_VERSION}.1`);
    const tok = await c.ok<RegistrationAvatarResponse>(uploadForRequest(c, await halves(600, 300), '?x=0.5&y=0&size=1'));
    expect(tok.token).toMatch(/^[A-Za-z0-9_-]{20,64}$/);
    // Only the hash of the token is stored
    expect(JSON.stringify(await t.db.kysely.selectFrom('registration_avatars').selectAll().execute())).not.toContain(tok.token);
    expect((await c.post('/api/auth/register', { ...profile(41), username: 'conavatar', password: 'With-Av4tar-p4ss', avatarToken: tok.token })).statusCode).toBe(202);
    const users = await admin.ok<{ users: AdminUser[] }>(admin.get('/api/admin/users'));
    const req = users.users.find((u) => u.username === 'conavatar');
    expect(req?.status).toBe('pending');
    expect(req?.avatar).toEqual({ rev: 1, url: `/api/admin/users/${req?.id}/avatar?v=1` });
    const pic = await admin.get(req?.avatar?.url ?? '');
    expect(isBlue(await centre(pic.rawPayload))).toBe(true);
    // A user cannot read the avatars of the administration
    expect(codeOf(await ana.get(req?.avatar?.url ?? ''))).toBe('forbidden');
    // The token is used once
    const again = await c.post('/api/auth/register', { ...profile(42), username: 'repite', password: 'Rep-Av4tar-p4ss', avatarToken: tok.token });
    expect(codeOf(again)).toBe('avatar-token');
    expect(await t.deps.accounts.byUsername('repite')).toBeNull();
    // Approved: the same picture belongs to the account
    await admin.ok(admin.post(`/api/admin/users/${req?.id}/approve`, {}));
    const person = await t.login({ username: 'conavatar', password: 'With-Av4tar-p4ss' });
    const s = await person.ok<SessionResponse>(person.get('/api/auth/me'));
    expect(s.user.avatar?.rev).toBe(1);
    expect(isBlue(await centre((await person.get('/api/me/avatar')).rawPayload))).toBe(true);
    const row = await t.deps.accounts.byUsername('conavatar');
    expect(avatarObjects(row?.uid ?? '')).toHaveLength(1);
  });

  it('an invalid picture is refused at once (the request is not sent); without a picture the request works', async () => {
    const c = t.client(`1${FORMAT_VERSION}.2`);
    expect(codeOf(await uploadForRequest(c, Buffer.from('is not an image')))).toBe('avatar-invalid');
    expect((await c.post('/api/auth/register', { ...profile(43), username: 'sinavatar', password: 'Sin-Av4tar-p4ss' })).statusCode).toBe(202);
    const users = await admin.ok<{ users: AdminUser[] }>(admin.get('/api/admin/users'));
    expect(users.users.find((u) => u.username === 'sinavatar')?.avatar).toBeNull();
    expect(codeOf(await c.post('/api/auth/register', { ...profile(44), username: 'tokenmalo', password: 'Tok-Av4tar-p4ss', avatarToken: '../../etc' }))).toBe('avatar-token');
  });

  it('a rejected request takes its picture with it; a picture never used expires and is removed', async () => {
    const c = t.client(`1${FORMAT_VERSION}.3`);
    const tok = await c.ok<RegistrationAvatarResponse>(uploadForRequest(c, await solid(300, 300, '#777777')));
    await c.ok(c.post('/api/auth/register', { ...profile(45), username: 'rechazo', password: 'Rech-Av4tar-p4ss', avatarToken: tok.token }));
    const rejected = await t.deps.accounts.byUsername('rechazo');
    expect(avatarObjects(rejected?.uid ?? '')).toHaveLength(1);
    expect((await admin.del(`/api/admin/users/${rejected?.id}`)).statusCode).toBe(204);
    expect(avatarObjects(rejected?.uid ?? '')).toHaveLength(0);
    // Never used: after its expiry the maintenance removes it (and the request can no longer use it)
    const unused = await c.ok<RegistrationAvatarResponse>(uploadForRequest(c, await solid(300, 300, '#888888')));
    const stored = await t.db.kysely.selectFrom('registration_avatars as r').innerJoin('storage_objects as o', 'o.id', 'r.object_id').select(['o.object_key']).where('r.used_at', 'is', null).execute();
    expect(stored.length).toBeGreaterThanOrEqual(1);
    clock += AVATAR.registrationTokenTtlMs + 1;
    try {
      expect(codeOf(await c.post('/api/auth/register', { ...profile(46), username: 'tarde', password: 'Late-Av4tar-p4ss', avatarToken: unused.token }))).toBe('avatar-token');
      expect(await t.deps.avatars.cleanExpiredRegistrations()).toBeGreaterThanOrEqual(1);
    } finally {
      clock = Date.parse('2026-11-09T15:00:00.000Z');
    }
    for (const s of stored) expect(t.store.objects.has(s.object_key)).toBe(false);
  });

  it('is refused when the server takes no requests', async () => {
    const closed = await startApp({ REGISTRATION_ENABLED: 'false' });
    try {
      const c = closed.client(`1${FORMAT_VERSION}.9`);
      expect(codeOf(await c.send('POST', '/api/auth/register/avatar', await solid(100, 100, '#000000'), { 'content-type': 'image/png' }))).toBe('registration-closed');
    } finally {
      await closed.close();
    }
  });
});
