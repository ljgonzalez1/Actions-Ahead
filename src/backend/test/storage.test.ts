import { STORAGE_CATALOG } from '@plan/config';
import type { AttachmentUploadResponse, EditResponse, PlanResponse, StorageDeletionEntry, StoragePurgePreview, StoragePurgeResult, StorageReconcileResult, StorageSummary } from '@plan/core';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sha256 } from '../src/db/util.ts';
import { buildObjectKey, formatKeyTimestamp, parseKeyTimestamp, parseObjectKey } from '../src/services/storage/keys.ts';
import { MemoryStore, StorageError } from '../src/services/storage/objectStore.ts';
import { ADMIN, ANA, codeOf, startApp, uid, type Client, type TestApp } from './helpers.ts';

/**
 * AP2_S3_CLAVES_USUARIO, AP2_S3_REFERENCIAS, AP2_S3_RECORTAR, AP2_S3_RECUPERAR: keys per user with
 * the hash of each object and a timestamp, reserved in PostgreSQL; the catalog of objects and
 * references; the purge with its re-checks; failures of the store told apart. The store is the
 * MemoryStore (conditional writes and deletes, and injected failures); the bundled versitygw and a
 * real AWS/MinIO/R2 endpoint are NOT exercised here (not verified).
 */

let t: TestApp;
let ana: Client;
let admin: Client;
let clock = Date.parse('2026-11-09T12:00:00.000Z');
const now = () => clock;
const LINE = uid('lineaalmacen');
const STEP = uid('pasoalmacen');
let anaId = 0;
let anaUid = '';

const up = (c: Client, step: string, name: string, data: Buffer, type = 'text/plain') => c.send('POST', `/api/steps/${step}/attachments`, data, { 'content-type': type, 'x-file-name': encodeURIComponent(name) });

beforeAll(async () => {
  t = await startApp({}, undefined, { now });
  ana = await t.login(ANA);
  admin = await t.login(ADMIN);
  const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
  await ana.ok<EditResponse>(
    ana.post('/api/plan/edit', {
      rev: p.rev,
      ops: [
        { op: 'line.create', uid: LINE, line: { name: 'Almacén' } },
        { op: 'step.create', uid: STEP, line: LINE, step: { title: 'Documentos' } },
      ],
    }),
  );
  const u = await t.deps.accounts.byUsername(ANA.username);
  anaId = u?.id ?? 0;
  anaUid = u?.uid ?? '';
}, 60_000);
afterAll(async () => t.close());

const catalogRow = (key: string) => t.db.kysely.selectFrom('storage_objects').selectAll().where('object_key', '=', key).executeTakeFirst();

describe('AP2_S3_CLAVES_USUARIO · keys of their own folder, hash and timestamp', () => {
  it('the timestamp is UTC with millisecond precision and reads back (edges of a day and of a second)', () => {
    expect(formatKeyTimestamp(0)).toBe('19700101T000000000Z');
    expect(formatKeyTimestamp(Date.parse('2026-11-09T21:45:31.123Z'))).toBe('20261109T214531123Z');
    expect(formatKeyTimestamp(Date.parse('2026-12-31T23:59:59.999Z'))).toBe('20261231T235959999Z');
    for (const ms of [0, 1, 999, 1000, Date.parse('2026-11-09T21:45:31.123Z')]) expect(parseKeyTimestamp(formatKeyTimestamp(ms))).toBe(ms);
    expect(parseKeyTimestamp('20261109T2145311Z')).toBeNaN();
  });

  it('builds and parses «users/{uid}/{documents|thumbnails|avatars}/{sha256}-{timestamp}.{ext}», and refuses anything else', () => {
    const h = sha256('hola');
    const key = buildObjectKey(anaUid, 'document', h, 1000, 'ZIP');
    expect(key).toBe(`users/${anaUid}/documents/${h}-19700101T000001000Z.zip`);
    expect(parseObjectKey(key)).toEqual({ userUid: anaUid, kind: 'document', sha256: h, createdMs: 1000, ext: 'zip' });
    expect(parseObjectKey(buildObjectKey(anaUid, 'thumbnail', h, 5, 'webp'))?.kind).toBe('thumbnail');
    expect(parseObjectKey(buildObjectKey(anaUid, 'avatar', h, 5, 'webp'))?.kind).toBe('avatar');
    expect(() => buildObjectKey('short', 'document', h, 0, 'zip')).toThrow();
    expect(() => buildObjectKey(anaUid, 'document', 'nothex', 0, 'zip')).toThrow();
    expect(() => buildObjectKey(anaUid, 'document', h, 0, '../x')).toThrow();
    expect(parseObjectKey(`users/${anaUid}/${uid('viejo')}`)).toBeNull();
  });

  it('two users with the same file get the same hash under their own folders', async () => {
    await admin.ok(admin.post('/api/admin/users', { username: 'beto', password: 'Beto-p4ss-w0rd' }));
    const beto = await t.login({ username: 'beto', password: 'Beto-p4ss-w0rd' });
    const p = await beto.ok<PlanResponse>(beto.get('/api/plan'));
    const line = uid('lineabeto');
    const step = uid('pasobeto');
    await beto.ok(
      beto.post('/api/plan/edit', {
        rev: p.rev,
        ops: [
          { op: 'line.create', uid: line, line: { name: 'B' } },
          { op: 'step.create', uid: step, line, step: { title: 'B' } },
        ],
      }),
    );
    const object = await t.deps.storage.publish({ userId: anaId, userUid: anaUid, kind: 'document', data: Buffer.from('mismo archivo'), contentType: 'text/plain', ext: 'txt' });
    const betoRow = await t.deps.accounts.byUsername('beto');
    const other = await t.deps.storage.publish({ userId: betoRow?.id ?? 0, userUid: betoRow?.uid ?? '', kind: 'document', data: Buffer.from('mismo archivo'), contentType: 'text/plain', ext: 'txt' });
    expect(parseObjectKey(object.key)?.sha256).toBe(parseObjectKey(other.key)?.sha256);
    expect(object.key.startsWith(`users/${anaUid}/documents/`)).toBe(true);
    expect(other.key.startsWith(`users/${betoRow?.uid}/documents/`)).toBe(true);
    // Through the API, each one reaches only its own
    const r = await beto.ok<AttachmentUploadResponse>(up(beto, step, 'nota.txt', Buffer.from('de beto')));
    expect((await ana.get(`/api/attachments/${r.attachment.uid}`)).statusCode).toBe(404);
    await t.deps.storage.abandon([object, other]);
  });

  it('two simultaneous uploads of the same bytes at the same millisecond: the second takes the next one, nothing is overwritten', async () => {
    const data = Buffer.from('colisión forzada');
    const [a, b] = await Promise.all([
      t.deps.storage.publish({ userId: anaId, userUid: anaUid, kind: 'document', data, contentType: 'text/plain', ext: 'txt' }),
      t.deps.storage.publish({ userId: anaId, userUid: anaUid, kind: 'document', data, contentType: 'text/plain', ext: 'txt' }),
    ]);
    expect(a.key).not.toBe(b.key);
    const stamps = [parseObjectKey(a.key)?.createdMs, parseObjectKey(b.key)?.createdMs].sort();
    expect(stamps).toEqual([clock, clock + 1]);
    expect(t.store.objects.get(a.key)?.data.toString()).toBe('colisión forzada');
    expect(t.store.objects.get(b.key)?.data.toString()).toBe('colisión forzada');
    // Through the API too: two uploads at the same instant, both readable
    const [x, y] = await Promise.all([ana.ok<AttachmentUploadResponse>(up(ana, STEP, 'a.txt', data)), ana.ok<AttachmentUploadResponse>(up(ana, STEP, 'b.txt', data))]);
    expect((await ana.get(`/api/attachments/${x.attachment.uid}`)).body).toBe('colisión forzada');
    expect((await ana.get(`/api/attachments/${y.attachment.uid}`)).body).toBe('colisión forzada');
    await t.deps.storage.abandon([a, b]);
  });

  it('an object the catalog does not know at the reserved key is protected (If-None-Match): another timestamp is used', async () => {
    const data = Buffer.from('ya existe en el almacenamiento');
    const taken = buildObjectKey(anaUid, 'document', createHash('sha256').update(data).digest('hex'), clock, 'txt');
    await t.store.put(taken, Buffer.from('objeto ajeno'), 'text/plain');
    const o = await t.deps.storage.publish({ userId: anaId, userUid: anaUid, kind: 'document', data, contentType: 'text/plain', ext: 'txt' });
    expect(o.key).not.toBe(taken);
    expect(parseObjectKey(o.key)?.createdMs).toBe(clock + 1);
    expect(t.store.objects.get(taken)?.data.toString()).toBe('objeto ajeno');
    expect(await catalogRow(taken)).toBeUndefined();
    await t.deps.storage.abandon([o]);
    t.store.objects.delete(taken);
  });

  it('a store that ignores conditions still never gets two writes to one key from this app (unique reservations)', async () => {
    const plain = new MemoryStore();
    plain.capabilities = { conditionalWrite: false, conditionalDelete: false };
    const other = await startApp({}, undefined, { now, store: plain });
    try {
      const u = await other.deps.accounts.byUsername(ANA.username);
      const data = Buffer.from('sin condiciones');
      const list = await Promise.all(Array.from({ length: 4 }, () => other.deps.storage.publish({ userId: u?.id ?? 0, userUid: u?.uid ?? '', kind: 'document', data, contentType: 'text/plain', ext: 'txt' })));
      expect(new Set(list.map((o) => o.key)).size).toBe(4);
    } finally {
      await other.close();
    }
  });
});

describe('AP2_S3_REFERENCIAS · the catalog of objects and references', () => {
  it('an object with two references survives losing one, and goes when it loses the last', async () => {
    const r = await ana.ok<AttachmentUploadResponse>(up(ana, STEP, 'compartido.txt', Buffer.from('dos referencias')));
    const row = await t.db.kysely.selectFrom('attachments').select(['object_key']).where('uid', '=', r.attachment.uid).executeTakeFirstOrThrow();
    const obj = await catalogRow(row.object_key);
    // Another entity uses the same object (for example a re-imported reference: integration point of the private YAML)
    await t.db.kysely.transaction().execute((trx) => t.deps.storage.addRef(trx, Number(obj?.id), { kind: 'import-test', uid: uid('otro'), role: 'file', userId: anaId }));
    await ana.ok(ana.del(`/api/attachments/${r.attachment.uid}`));
    expect(t.store.objects.has(row.object_key)).toBe(true);
    expect((await catalogRow(row.object_key))?.state).toBe('available');
    const queued = await t.db.kysely.transaction().execute((trx) => t.deps.storage.release(trx, 'import-test', [uid('otro')], 'test'));
    expect(queued).toHaveLength(1);
    await t.deps.storage.processDeletions({ ids: queued });
    expect(t.store.objects.has(row.object_key)).toBe(false);
    expect(await catalogRow(row.object_key)).toBeUndefined();
  });

  it('reconciles what a crash left: a reservation whose object never arrived, an upload never confirmed, references out of step', async () => {
    const start = clock;
    try {
      // 1. Reserved, never written (the process stopped before the PUT)
      const lost = await t.deps.storage.reserve({ userId: anaId, userUid: anaUid, kind: 'document', contentType: 'application/zip', ext: 'zip', sha256: sha256('nunca llegó'), size: 10 });
      // 2. Written, never confirmed (the process stopped before the commit)
      const orphan = await t.deps.storage.publish({ userId: anaId, userUid: anaUid, kind: 'document', data: Buffer.from('llegó sin confirmar'), contentType: 'application/zip', ext: 'zip' });
      // 3. A reference removed by hand while the object stayed «available»
      const r = await ana.ok<AttachmentUploadResponse>(up(ana, STEP, 'desfase.txt', Buffer.from('desfase')));
      const key = (await t.db.kysely.selectFrom('attachments').select('object_key').where('uid', '=', r.attachment.uid).executeTakeFirstOrThrow()).object_key;
      const drifted = await catalogRow(key);
      await t.db.kysely.deleteFrom('storage_refs').where('object_id', '=', Number(drifted?.id)).execute();
      // Before the grace period: the reservations are uploads in progress, untouched
      let rec = await admin.ok<StorageReconcileResult>(admin.post('/api/admin/storage/reconcile'));
      expect(rec).toMatchObject({ incompleteRemoved: 0, incompleteKept: 0, orphansMarked: 1 });
      expect((await catalogRow(lost.key))?.state).toBe('pending');
      clock += STORAGE_CATALOG.pendingGraceMs + 1;
      rec = await admin.ok<StorageReconcileResult>(admin.post('/api/admin/storage/reconcile'));
      expect(rec).toMatchObject({ incompleteRemoved: 1, incompleteKept: 1 });
      expect(await catalogRow(lost.key)).toBeUndefined();
      expect((await catalogRow(orphan.key))?.state).toBe('review');
      // The reference comes back: available again
      await t.db.kysely
        .insertInto('storage_refs')
        .values({ object_id: Number(drifted?.id), entity_kind: 'attachment', entity_uid: r.attachment.uid, role: 'file', user_id: anaId, created_at: new Date(clock).toISOString() })
        .execute();
      rec = await admin.ok<StorageReconcileResult>(admin.post('/api/admin/storage/reconcile'));
      expect(rec.repaired).toBe(1);
      expect((await catalogRow(key))?.state).toBe('available');
      const summary = await admin.ok<StorageSummary>(admin.get('/api/admin/storage'));
      expect(summary.states.review.count).toBeGreaterThanOrEqual(1);
      expect(summary.capabilities).toEqual({ conditionalWrite: true, conditionalDelete: true });
      expect(summary.reconciledAt).not.toBeNull();
      await ana.ok(ana.del(`/api/attachments/${r.attachment.uid}`));
    } finally {
      clock = start;
    }
  });
});

describe('AP2_S3_RECORTAR · purge with preview, confirmation and re-checks', () => {
  /** An object of Ana that nothing references (a purge candidate) */
  async function candidate(text: string) {
    const o = await t.deps.storage.publish({ userId: anaId, userUid: anaUid, kind: 'document', data: Buffer.from(text), contentType: 'application/zip', ext: 'zip' });
    await t.db.kysely.updateTable('storage_objects').set({ state: 'review' }).where('id', '=', o.id).execute();
    return o;
  }

  it('previews (only the administrator), confirms, deletes and logs every object; a stray object of the store is included after its grace', async () => {
    expect(codeOf(await ana.post('/api/admin/storage/preview'))).toBe('forbidden');
    const a = await candidate('candidato uno');
    const b = await candidate('candidato dos');
    const strayKey = `users/${anaUid}/documents/${'f'.repeat(64)}-20200101T000000000Z.zip`;
    t.store.objects.set(strayKey, { data: Buffer.from('suelto'), type: 'application/zip', at: new Date(clock - STORAGE_CATALOG.strayGraceMs - 1).toISOString(), etag: '"s"' });
    const recentStray = `users/${anaUid}/documents/${'e'.repeat(64)}-20200101T000000000Z.zip`;
    t.store.objects.set(recentStray, { data: Buffer.from('reciente'), type: 'application/zip', at: new Date(clock).toISOString(), etag: '"r"' });
    const p = await admin.ok<StoragePurgePreview>(admin.post('/api/admin/storage/preview'));
    const keys = p.candidates.map((c) => c.key);
    expect(keys).toEqual(expect.arrayContaining([a.key, b.key, strayKey]));
    expect(keys).not.toContain(recentStray);
    expect(p.candidates.find((c) => c.key === strayKey)).toMatchObject({ reason: 'stray', kind: 'stray', owner: ANA.username });
    expect(p.candidates.find((c) => c.key === a.key)).toMatchObject({ reason: 'unreferenced', owner: ANA.username });
    // Nothing is deleted by the preview
    expect(t.store.objects.has(a.key)).toBe(true);
    const r = await admin.ok<StoragePurgeResult>(admin.post('/api/admin/storage/purge', { token: p.token }));
    expect(r.deleted).toBe(p.total);
    for (const k of [a.key, b.key, strayKey]) expect(t.store.objects.has(k)).toBe(false);
    expect(t.store.objects.has(recentStray)).toBe(true);
    const log = await admin.ok<{ entries: StorageDeletionEntry[] }>(admin.get('/api/admin/storage/deletions'));
    expect(log.entries.filter((e) => e.runId === r.runId).map((e) => e.status)).toEqual(Array(p.total).fill('deleted'));
    // The same confirmation twice does nothing again; a forged one is refused
    expect(codeOf(await admin.post('/api/admin/storage/purge', { token: p.token }))).toBe('purge-token');
    expect(codeOf(await admin.post('/api/admin/storage/purge', { token: `${'0'.repeat(24)}.forged` }))).toBe('purge-token');
    t.store.objects.delete(recentStray);
  });

  it('a reference that appears between the preview and the confirmation protects the object (an upload, an avatar change, a restore)', async () => {
    const used = await candidate('se vuelve a usar');
    const free = await candidate('sigue libre');
    const p = await admin.ok<StoragePurgePreview>(admin.post('/api/admin/storage/preview'));
    expect(p.candidates.map((c) => c.key)).toEqual(expect.arrayContaining([used.key, free.key]));
    await t.db.kysely.transaction().execute((trx) => t.deps.storage.addRef(trx, used.id, { kind: 'restore-test', uid: uid('restaurado'), role: 'file', userId: anaId }));
    const r = await admin.ok<StoragePurgeResult>(admin.post('/api/admin/storage/purge', { token: p.token }));
    expect(t.store.objects.has(used.key)).toBe(true);
    expect(t.store.objects.has(free.key)).toBe(false);
    expect(r.skipped).toBeGreaterThanOrEqual(1);
    expect((await catalogRow(used.key))?.state).toBe('available');
    await t.db.kysely.transaction().execute((trx) => t.deps.storage.release(trx, 'restore-test', [uid('restaurado')], 'test'));
    await t.deps.storage.processDeletions();
  });

  it('an object being deleted refuses a new reference (storage-gone): a purge and a new reference never cross', async () => {
    const o = await candidate('en borrado');
    const run = 'f'.repeat(24);
    const q = await t.deps.storage.queueCandidate(o.id, run, new Set());
    expect(q.queued).not.toBeNull();
    const late = await t.db.kysely
      .transaction()
      .execute((trx) => t.deps.storage.addRef(trx, o.id, { kind: 'late', uid: uid('tarde'), role: 'file', userId: anaId }))
      .catch((e: unknown) => e);
    expect(late).toMatchObject({ code: 'storage-gone', status: 409 });
    await t.deps.storage.processDeletions({ ids: [q.queued ?? 0] });
    expect(t.store.objects.has(o.key)).toBe(false);
  });

  it('a restorable backup that still needs an object protects it (retention provider); a failing provider protects everything', async () => {
    const kept = await candidate('lo necesita un respaldo');
    const gone = await candidate('nadie lo necesita');
    t.deps.storage.registerRetentionProvider({ name: 'test-backup', retainedKeys: async (_store, keys) => new Set(keys.filter((k) => k === kept.key)) });
    try {
      const p = await admin.ok<StoragePurgePreview>(admin.post('/api/admin/storage/preview'));
      expect(p.candidates.map((c) => c.key)).not.toContain(kept.key);
      expect(p.retained).toBeGreaterThanOrEqual(1);
      await admin.ok(admin.post('/api/admin/storage/purge', { token: p.token }));
      expect(t.store.objects.has(kept.key)).toBe(true);
      expect(t.store.objects.has(gone.key)).toBe(false);
      // Retention appears after the preview: the deletion itself is re-checked
      t.deps.storage.unregisterRetentionProvider('test-backup');
      const p2 = await admin.ok<StoragePurgePreview>(admin.post('/api/admin/storage/preview'));
      expect(p2.candidates.map((c) => c.key)).toContain(kept.key);
      t.deps.storage.registerRetentionProvider({
        name: 'broken-backup',
        retainedKeys: async () => {
          throw new Error('backup database down');
        },
      });
      const r = await admin.ok<StoragePurgeResult>(admin.post('/api/admin/storage/purge', { token: p2.token }));
      expect(r.deleted).toBe(0);
      expect(t.store.objects.has(kept.key)).toBe(true);
    } finally {
      t.deps.storage.unregisterRetentionProvider('test-backup');
      t.deps.storage.unregisterRetentionProvider('broken-backup');
    }
  });

  it('the PostgreSQL backup is registered as a retention provider: what it needs is kept, and a restore in progress keeps everything (fail-closed)', async () => {
    const needed = await candidate('lo necesita el respaldo PostgreSQL');
    const free = await candidate('el respaldo no lo necesita');
    const spy = vi.spyOn(t.deps.pgBackup.retention, 'listObjectKeysNeededByBackup').mockResolvedValue(new Set([needed.key]));
    try {
      const p = await admin.ok<StoragePurgePreview>(admin.post('/api/admin/storage/preview'));
      expect(p.candidates.map((c) => c.key)).toContain(free.key);
      expect(p.candidates.map((c) => c.key)).not.toContain(needed.key);
      await admin.ok(admin.post('/api/admin/storage/purge', { token: p.token }));
      expect(t.store.objects.has(needed.key)).toBe(true);
      expect(t.store.objects.has(free.key)).toBe(false);
      // A restore starts between the preview and the confirmation: the provider refuses and nothing is deleted
      spy.mockResolvedValue(new Set());
      const other = await candidate('se purgaría si no hubiera restauración');
      const p2 = await admin.ok<StoragePurgePreview>(admin.post('/api/admin/storage/preview'));
      expect(p2.candidates.map((c) => c.key)).toEqual(expect.arrayContaining([needed.key, other.key]));
      spy.mockRejectedValue(new Error('A restore is running: try the purge again when it ends'));
      const r = await admin.ok<StoragePurgeResult>(admin.post('/api/admin/storage/purge', { token: p2.token }));
      expect(r.deleted).toBe(0);
      expect(t.store.objects.has(needed.key)).toBe(true);
      expect(t.store.objects.has(other.key)).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('a failed deletion stays pending and is retried safely; a crash after the store deleted it ends as deleted', async () => {
    const o = await candidate('falla al borrar');
    let failOnce = true;
    t.store.beforeOp = (op, key) => {
      if (op === 'delete' && key === o.key && failOnce) {
        failOnce = false;
        throw new StorageError('unavailable', 'connection reset');
      }
    };
    const p = await admin.ok<StoragePurgePreview>(admin.post('/api/admin/storage/preview'));
    const r = await admin.ok<StoragePurgeResult>(admin.post('/api/admin/storage/purge', { token: p.token })).finally(() => (t.store.beforeOp = null));
    expect(r.failed).toBeGreaterThanOrEqual(1);
    expect(r.entries.find((e) => e.key === o.key)).toMatchObject({ status: 'pending', attempts: 1 });
    expect(t.store.objects.has(o.key)).toBe(true);
    expect((await admin.ok<StorageSummary>(admin.get('/api/admin/storage'))).deletions.pending).toBeGreaterThanOrEqual(1);
    const retry = await admin.ok<StoragePurgeResult>(admin.post('/api/admin/storage/deletions/retry'));
    expect(retry.entries.find((e) => e.key === o.key)?.status).toBe('deleted');
    expect(t.store.objects.has(o.key)).toBe(false);
    // Refused keys are not retried by themselves (failed), but by hand once fixed
    const d = await candidate('acceso denegado');
    t.store.injectFault('delete', new StorageError('denied', 'AccessDenied', 403));
    const q = await t.deps.storage.queueCandidate(d.id, 'e'.repeat(24), new Set());
    expect((await t.deps.storage.processDeletions({ ids: [q.queued ?? 0] }))[0]).toMatchObject({ status: 'failed' });
    expect((await t.deps.storage.processDeletions({ ids: [q.queued ?? 0], includeFailed: true }))[0]).toMatchObject({ status: 'deleted' });
    // The store deleted it but the process stopped before writing the result: the retry finds it absent and ends it
    const c = await candidate('caída tras borrar');
    const q2 = await t.deps.storage.queueCandidate(c.id, 'd'.repeat(24), new Set());
    t.store.objects.delete(c.key);
    expect((await t.deps.storage.processDeletions({ ids: [q2.queued ?? 0] }))[0]).toMatchObject({ status: 'deleted' });
    expect(await catalogRow(c.key)).toBeUndefined();
  });

  it('an object that changed in the store meanwhile is not deleted (conditional delete on its etag)', async () => {
    const o = await candidate('cambia en el almacenamiento');
    const q = await t.deps.storage.queueCandidate(o.id, 'c'.repeat(24), new Set());
    await t.store.put(o.key, Buffer.from('otro contenido'), 'application/zip');
    expect((await t.deps.storage.processDeletions({ ids: [q.queued ?? 0] }))[0]).toMatchObject({ status: 'skipped', detail: 'changed in the store' });
    expect(t.store.objects.get(o.key)?.data.toString()).toBe('otro contenido');
    expect((await catalogRow(o.key))?.state).toBe('review');
  });
});

describe('AP2_S3_RECUPERAR · failures of the store told apart, the rest of the app keeps working', () => {
  it('missing (404), denied (502), timeout and unavailable (503 with Retry-After); the reference is kept and the file comes back', async () => {
    const r = await ana.ok<AttachmentUploadResponse>(up(ana, STEP, 'recupera.txt', Buffer.from('vuelve a aparecer')));
    const url = `/api/attachments/${r.attachment.uid}`;
    const cases: Array<[StorageError, number, string]> = [
      [new StorageError('missing', 'NoSuchKey', 404), 404, 'file-missing'],
      [new StorageError('denied', 'AccessDenied', 403), 502, 'storage-denied'],
      [new StorageError('timeout', 'no answer'), 503, 'storage-timeout'],
      [new StorageError('unavailable', 'answered 503', 503), 503, 'storage-unavailable'],
    ];
    for (const [fault, status, code] of cases) {
      t.store.injectFault('get', fault);
      const res = await ana.get(url);
      expect(res.statusCode).toBe(status);
      expect(codeOf(res)).toBe(code);
      if (status === 503) expect(res.headers['retry-after']).toBe('5');
      // The plan and the rest of the views are not affected
      expect((await ana.get('/api/plan')).statusCode).toBe(200);
    }
    t.store.injectFault('get', new StorageError('unavailable', 'answered 503', 503));
    expect(codeOf(await ana.get(`${url}/thumb`))).toBe('storage-unavailable');
    // The reference was never dropped: once the store answers, the file is there
    expect(await t.db.kysely.selectFrom('attachments').select('uid').where('uid', '=', r.attachment.uid).executeTakeFirst()).toBeDefined();
    expect((await ana.get(url)).body).toBe('vuelve a aparecer');
    await ana.ok(ana.del(url));
  });

  it('an upload that fails in the store leaves nothing behind (no row, no reservation, no object)', async () => {
    const before = await t.db.kysely
      .selectFrom('storage_objects')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .executeTakeFirstOrThrow();
    t.store.injectFault('put', new StorageError('unavailable', 'answered 503', 503));
    const res = await up(ana, STEP, 'no-llega.txt', Buffer.from('no llega'));
    expect(res.statusCode).toBe(503);
    expect(codeOf(res)).toBe('storage-unavailable');
    const after = await t.db.kysely
      .selectFrom('storage_objects')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .executeTakeFirstOrThrow();
    expect(Number(after.n)).toBe(Number(before.n));
    // The thumbnail fails after the file was written: both are removed
    t.store.clearFaults();
    const pic = await import('sharp').then((s) =>
      s
        .default({ create: { width: 300, height: 200, channels: 3, background: '#2266aa' } })
        .png()
        .toBuffer(),
    );
    let puts = 0;
    t.store.beforeOp = (op) => {
      if (op === 'put' && ++puts === 2) throw new StorageError('timeout', 'no answer');
    };
    try {
      const objectsBefore = t.store.objects.size;
      const r2 = await up(ana, STEP, 'foto.png', pic, 'image/png');
      expect(codeOf(r2)).toBe('storage-timeout');
      expect(t.store.objects.size).toBe(objectsBefore);
    } finally {
      t.store.beforeOp = null;
    }
  });
});
