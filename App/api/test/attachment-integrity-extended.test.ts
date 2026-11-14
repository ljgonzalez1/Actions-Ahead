import { createHash } from 'node:crypto';
import { IMAGE, THUMBNAIL } from '@plan/config';
import type { AttachmentUploadResponse, EditResponse, OpResponse, PlanResponse } from '@plan/core';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fileKey, thumbKey } from '../src/services/storage/objectStore.ts';
import { opScope } from '../src/db/opScope.ts';
import { ANA, codeOf, startApp, uid, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let user: Client;
const LINE = uid('extendedattachmentline');
const STEP = uid('extendedattachmentstep');
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const upload = (name: string, type: string, bytes: Buffer) => user.send('POST', `/api/steps/${STEP}/attachments`, bytes, { 'content-type': type, 'x-file-name': encodeURIComponent(name) });

beforeAll(async () => {
  t = await startApp();
  user = await t.login(ANA);
  const plan = await user.ok<PlanResponse>(user.get('/api/plan'));
  await user.ok<EditResponse>(user.post('/api/plan/edit', { rev: plan.rev, ops: [
    { op: 'line.create', uid: LINE, line: { name: 'Extended storage tests' } },
    { op: 'step.create', uid: STEP, line: LINE, step: { title: 'Upload storage' } },
  ] }));
});
afterAll(async () => t.close());

describe('images and data integrity: production upload pipeline', () => {
  it('preserves transparency, does not enlarge a small image, and makes a separate 160px thumbnail', async () => {
    const source = await sharp({ create: { width: 42, height: 27, channels: 4, background: { r: 240, g: 10, b: 80, alpha: 0.2 } } }).png().toBuffer();
    const added = await user.ok<AttachmentUploadResponse>(upload('transparent.png', 'image/png', source));
    expect(added.attachment).toMatchObject({ kind: 'image', mime: 'image/webp', width: 42, height: 27, thumb: { w: THUMBNAIL.sizePx, h: THUMBNAIL.sizePx } });
    const file = await user.get(`/api/attachments/${added.attachment.uid}`);
    expect(file.statusCode).toBe(200);
    expect(await sharp(file.rawPayload).metadata()).toMatchObject({ format: 'webp', hasAlpha: true, width: 42, height: 27 });
    const thumb = await user.get(`/api/attachments/${added.attachment.uid}/thumb`);
    expect(await sharp(thumb.rawPayload).metadata()).toMatchObject({ format: 'webp', width: 160, height: 160 });
    // A second authenticated request sees the same committed object and metadata.
    expect((await user.get(`/api/attachments/${added.attachment.uid}`)).rawPayload).toEqual(file.rawPayload);
  });

  it('respects EXIF orientation and the bounding box without distorting dimensions', async () => {
    const jpeg = await sharp({ create: { width: 240, height: 90, channels: 3, background: '#aabbcc' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    expect((await sharp(jpeg).metadata()).orientation).toBe(6);
    const added = await user.ok<AttachmentUploadResponse>(upload('rotated.jpg', 'image/jpeg', jpeg));
    expect(added.attachment).toMatchObject({ width: 90, height: 240 });
    expect(await sharp((await user.get(`/api/attachments/${added.attachment.uid}`)).rawPayload).metadata()).toMatchObject({ width: 90, height: 240 });
    expect(IMAGE.serverQuality).toBe(95);
    expect(IMAGE.maxWidth).toBe(2048);
    expect(IMAGE.maxHeight).toBe(2048);
  });

  it('stores the exact content digest and an independent thumbnail digest with time and unique UID', async () => {
    const png = await sharp({ create: { width: 400, height: 210, channels: 3, background: '#3344aa' } }).png().toBuffer();
    const added = await user.ok<AttachmentUploadResponse>(upload('digest.png', 'image/png', png));
    const row = await t.db.kysely.selectFrom('attachments').selectAll().where('uid', '=', added.attachment.uid).executeTakeFirstOrThrow();
    const rendered = (await user.get(`/api/attachments/${added.attachment.uid}`)).rawPayload;
    const thumb = (await user.get(`/api/attachments/${added.attachment.uid}/thumb`)).rawPayload;
    expect(row.sha256).toBe(sha(rendered));
    expect(row.thumb_key).not.toBeNull();
    const docMatch = /\/documents\/([a-f0-9]{64})-(\d+)-([a-zA-Z0-9_-]+)\.zip$/.exec(row.object_key);
    const thumbMatch = /\/thumbnails\/([a-f0-9]{64})-(\d+)-([a-zA-Z0-9_-]+)\.webp$/.exec(row.thumb_key!);
    expect(docMatch?.[1]).toBe(sha(rendered));
    expect(thumbMatch?.[1]).toBe(sha(thumb));
    expect(docMatch?.[2]).toBe(thumbMatch?.[2]);
    expect(docMatch?.[3]).toBe(added.attachment.uid);
    expect(thumbMatch?.[3]).toBe(added.attachment.uid);
    expect(Number(docMatch?.[2])).toBeGreaterThan(0);
    expect(await t.store.get(row.object_key)).not.toBeNull();
    expect(await t.store.get(row.thumb_key!)).toEqual(thumb);
  });

  it('cleans both objects after losing the S3 thumbnail write response and leaves no attachment row', async () => {
    const png = await sharp({ create: { width: 120, height: 80, channels: 3, background: '#229977' } }).png().toBuffer();
    const original = t.store.put.bind(t.store);
    const previous = new Set(t.store.objects.keys());
    let attempts = 0;
    t.store.put = async (key, data, type) => {
      await original(key, data, type);
      if (++attempts === 2) throw new Error('injected loss of the S3 thumbnail write response');
    };
    try {
      const response = await upload('unfinished.png', 'image/png', png);
      expect(response.statusCode).toBe(503);
      expect(codeOf(response)).toBe('storage-unavailable');
    } finally { t.store.put = original; }
    expect(new Set(t.store.objects.keys())).toEqual(previous);
    expect(await t.db.kysely.selectFrom('attachments').select('uid').where('display_name', '=', 'unfinished.webp').executeTakeFirst()).toBeUndefined();
  });

  it('retains the private file and its applied receipt when the COMMIT response is lost', async () => {
    const data = Buffer.from('Committed attachment before connection loss\n');
    const path = `/api/steps/${STEP}/attachments`;
    const headers = { 'content-type': 'text/plain', 'x-file-name': 'committed.txt', 'x-op-id': 'qa-attachment-commit-loss' };
    // The operation endpoint can perform other transactions before the upload.
    // Intercept the actual upload transaction, not whichever transaction happens next.
    // Throw *after* Kysely has committed, simulating an acknowledgement lost in transit.
    const transaction = t.db.kysely.transaction.bind(t.db.kysely);
    let injected = 0;
    const builder = vi.spyOn(t.db.kysely, 'transaction').mockImplementation(() => {
      const current = transaction();
      if (opScope.getStore()?.opId === headers['x-op-id']) {
        const execute = current.execute.bind(current);
        vi.spyOn(current, 'execute').mockImplementation(async (callback) => {
          await execute(callback);
          injected++;
          throw new Error('injected lost PostgreSQL COMMIT response');
        });
      }
      return current;
    });
    try {
      const response = await user.send('POST', path, data, headers);
      expect(injected).toBe(1);
      expect(response.statusCode).toBe(500);
      expect(response.body).not.toContain('injected lost');
    } finally {
      builder.mockRestore();
    }
    const receipt = await user.ok<OpResponse>(user.get('/api/ops/qa-attachment-commit-loss'));
    expect(receipt.op.status).toBe('applied');
    const replay = await user.send('POST', path, data, headers);
    expect(replay.statusCode).toBe(202);
    expect(replay.headers['x-op-replay']).toBe('1');
    const rows = await t.db.kysely.selectFrom('attachments').select(['uid', 'object_key', 'thumb_key']).where('display_name', '=', 'committed.txt').execute();
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(await t.store.get(row.object_key)).not.toBeNull();
    if (row.thumb_key) expect(await t.store.get(row.thumb_key)).not.toBeNull();
    const download = await user.get(`/api/attachments/${row.uid}`);
    expect(download.statusCode).toBe(200);
    expect(download.rawPayload).toEqual(data);
  });

  it('same digest and timestamp still give different document/thumbnail keys for concurrent IDs', async () => {
    const uid1 = uid('uploadone');
    const uid2 = uid('uploadtwo');
    const digest = sha(Buffer.from('same exact bytes'));
    const stamp = Date.now();
    const first = fileKey('accountA', uid1, digest, stamp);
    const second = fileKey('accountA', uid2, digest, stamp);
    const other = fileKey('accountB', uid1, digest, stamp);
    expect(new Set([first, second, other]).size).toBe(3);
    expect(thumbKey('accountA', uid1, digest, stamp)).not.toBe(first);
    await Promise.all([t.store.put(first, Buffer.from('one'), 'application/zip'), t.store.put(second, Buffer.from('two'), 'application/zip')]);
    expect(await t.store.get(first)).toEqual(Buffer.from('one'));
    expect(await t.store.get(second)).toEqual(Buffer.from('two'));
    await t.store.delete([first, second]);
  });
});
