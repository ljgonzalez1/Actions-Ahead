import { ATTACHMENT_KINDS, IMAGE, THUMBNAIL } from '@plan/config';
import type { AttachmentUploadResponse, EditResponse, PlanResponse, SyncResponse, UploadPreviewResponse } from '@plan/core';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ANA, codeOf, startApp, uid, type Client, type TestApp } from './helpers.ts';

let t: TestApp;
let ana: Client;
const LINE = uid('lineaarchivos');
const STEP = uid('pasoconarchivos');
const OTHER = uid('pasootro');

beforeAll(async () => {
  t = await startApp();
  ana = await t.login(ANA);
  const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
  await ana.ok<EditResponse>(
    ana.post('/api/plan/edit', {
      rev: p.rev,
      ops: [
        { op: 'line.create', uid: LINE, line: { name: 'Trámites' } },
        { op: 'step.create', uid: STEP, line: LINE, step: { title: 'Contrato de arriendo' } },
        { op: 'step.create', uid: OTHER, line: LINE, step: { title: 'Fotos del departamento' } },
      ],
    }),
  );
}, 60_000);
afterAll(async () => t.close());

const png = (w: number, h: number, color = '#3366cc') => sharp({ create: { width: w, height: h, channels: 3, background: color } }).png().toBuffer();

/** A small valid PDF (one page with a line of text), with a correct cross-reference table */
function pdf(text = 'Contrato'): Buffer {
  const content = `BT /F1 28 Tf 40 300 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const up = (c: Client, step: string, name: string, type: string, data: Buffer) =>
  c.send('POST', `/api/steps/${step}/attachments`, data, { 'content-type': type, 'x-file-name': encodeURIComponent(name) });
const upLine = (c: Client, line: string, name: string, type: string, data: Buffer) =>
  c.send('POST', `/api/lines/${line}/attachments`, data, { 'content-type': type, 'x-file-name': encodeURIComponent(name) });
const SIDE = THUMBNAIL.sizePx;
const MAX = ATTACHMENT_KINDS.image.maxPerOwner;

describe('photos', () => {
  it('are stored as WebP within 2048 px keeping their proportions, with a square thumbnail (cropped)', async () => {
    const r = await ana.ok<AttachmentUploadResponse>(up(ana, STEP, 'Fachada.png', 'image/png', await png(3000, 1500)));
    expect(r.attachment).toMatchObject({ kind: 'image', mime: 'image/webp', name: 'Fachada.webp', storedName: 'Fachada.webp', width: 2048, height: 1024, owner: STEP, ownerKind: 'step' });
    expect(r.attachment.thumb).toEqual({ w: SIDE, h: SIDE });
    const file = await ana.get(`/api/attachments/${r.attachment.uid}`);
    expect(file.headers['content-type']).toBe('image/webp');
    expect(String(file.headers['content-disposition'])).toMatch(/^attachment; filename="Fachada\.webp"/);
    expect(String(file.headers['content-security-policy'])).toMatch(/sandbox/);
    const meta = await sharp(file.rawPayload).metadata();
    expect(meta).toMatchObject({ format: 'webp', width: 2048, height: 1024 });
    const thumb = await ana.get(`/api/attachments/${r.attachment.uid}/thumb`);
    expect(thumb.headers['content-type']).toBe('image/webp');
    expect(await sharp(thumb.rawPayload).metadata()).toMatchObject({ width: SIDE, height: SIDE });
    // Inline (to show it in the site) or as a download, always with the stored name
    expect(String((await ana.get(`/api/attachments/${r.attachment.uid}?inline=1`)).headers['content-disposition'])).toMatch(/^inline; filename="Fachada\.webp"/);
  });

  it('fit vertical and horizontal photos in the 2048 × 2048 box without deforming them, at quality 95 (APP_IMAGENES_WEBP)', async () => {
    expect(IMAGE).toMatchObject({ serverQuality: 95, clientQuality: 0.95, maxWidth: 2048, maxHeight: 2048 });
    expect('clientQualityFallbacks' in IMAGE).toBe(false);
    const tall = await ana.ok<AttachmentUploadResponse>(up(ana, OTHER, 'torre.png', 'image/png', await png(1200, 4800)));
    expect(tall.attachment).toMatchObject({ width: 512, height: 2048 });
    const wide = await ana.ok<AttachmentUploadResponse>(up(ana, OTHER, 'panorama.png', 'image/png', await png(5000, 1000)));
    expect(wide.attachment).toMatchObject({ width: 2048, height: 410 });
    // Exactly the box: kept as it is
    const box = await ana.ok<AttachmentUploadResponse>(up(ana, OTHER, 'caja.png', 'image/png', await png(2048, 2048)));
    expect(box.attachment).toMatchObject({ width: 2048, height: 2048 });
    // The stored file is what the record says, and the thumbnails keep their size
    const meta = await sharp((await ana.get(`/api/attachments/${tall.attachment.uid}`)).rawPayload).metadata();
    expect(meta).toMatchObject({ format: 'webp', width: 512, height: 2048 });
    expect(tall.attachment.thumb).toEqual({ w: SIDE, h: SIDE });
    for (const a of [tall, wide, box]) await ana.ok(ana.del(`/api/attachments/${a.attachment.uid}`));
  });

  it('never grows small pictures (their thumbnail is enlarged to the square)', async () => {
    const r = await ana.ok<AttachmentUploadResponse>(up(ana, OTHER, 'mini.jpg', 'image/jpeg', await sharp({ create: { width: 90, height: 60, channels: 3, background: '#cc3366' } }).jpeg().toBuffer()));
    expect(r.attachment).toMatchObject({ width: 90, height: 60, thumb: { w: SIDE, h: SIDE } });
  });

  it(`accepts at most ${MAX} of a kind on a step`, async () => {
    const pic = await png(200, 100);
    for (let i = 0; i < MAX - 2; i++) await ana.ok(up(ana, OTHER, `foto ${i}.png`, 'image/png', pic));
    const last = await ana.ok<AttachmentUploadResponse>(up(ana, OTHER, 'última.png', 'image/png', pic));
    expect(last.attachment.position).toBe(MAX - 1);
    const extra = await up(ana, OTHER, 'sobra.png', 'image/png', pic);
    expect(extra.statusCode).toBe(409);
    expect(codeOf(extra)).toBe('attachment-limit');
    expect((extra.json() as { error: { params?: { max?: number } } }).error.params?.max).toBe(MAX);
    // Other kinds have their own count
    await ana.ok(up(ana, OTHER, 'nota.txt', 'text/plain', Buffer.from('nota')));
  });

  it('rejects files that are not pictures', async () => {
    const r = await up(ana, STEP, 'falsa.png', 'image/png', Buffer.from('this is not a picture at all'));
    expect(r.statusCode).toBe(422);
    expect(codeOf(r)).toBe('attachment-invalid');
  });
});

describe('documents', () => {
  it('keeps a PDF exactly as uploaded and draws its first page as the thumbnail', async () => {
    const data = pdf();
    const r = await ana.ok<AttachmentUploadResponse>(up(ana, STEP, 'Contrato firmado.pdf', 'application/pdf', data));
    expect(r.attachment).toMatchObject({ kind: 'pdf', pages: 1, size: data.length, storedName: 'Contrato firmado.pdf' });
    expect(r.attachment.thumb).toEqual({ w: SIDE, h: SIDE });
    const thumb = await ana.get(`/api/attachments/${r.attachment.uid}/thumb`);
    expect(await sharp(thumb.rawPayload).metadata()).toMatchObject({ format: 'webp', width: SIDE, height: SIDE });
    const file = await ana.get(`/api/attachments/${r.attachment.uid}`);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(Buffer.compare(file.rawPayload, data)).toBe(0);
  });

  it('rejects broken PDFs', async () => {
    const r = await up(ana, STEP, 'roto.pdf', 'application/pdf', Buffer.from('%PDF-1.4\nnot really a pdf'));
    expect(r.statusCode).toBe(422);
    expect(codeOf(r)).toBe('attachment-invalid');
  });

  it('keeps Markdown and text as uploaded (UTF-8), with a drawn thumbnail', async () => {
    const md = Buffer.from('# Lista de mudanza\n\n- Cajas\n- **Cinta**\n\nLlamar a la empresa el lunes.\n', 'utf8');
    // Browsers often give .md files no type: the site sends them as application/octet-stream
    const m = await ana.ok<AttachmentUploadResponse>(up(ana, STEP, 'mudanza.md', 'application/octet-stream', md));
    expect(m.attachment).toMatchObject({ kind: 'markdown', mime: 'text/markdown', storedName: 'mudanza.md' });
    expect(m.attachment.thumb).not.toBeNull();
    const txt = Buffer.from('Teléfono del conserje: +56 9 8765 4321\nनमस्ते\n', 'utf8');
    const x = await ana.ok<AttachmentUploadResponse>(up(ana, STEP, 'notas.txt', 'text/plain', txt));
    expect(x.attachment.kind).toBe('text');
    const back = await ana.get(`/api/attachments/${x.attachment.uid}`);
    expect(back.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(back.body).toBe(txt.toString('utf8'));
  });

  it('rejects binary content disguised as text, and kinds that are not accepted', async () => {
    const bin = await up(ana, STEP, 'datos.txt', 'text/plain', Buffer.from([0, 1, 2, 3, 0, 0, 255, 254, 0, 7]));
    expect(codeOf(bin)).toBe('attachment-invalid');
    const exe = await up(ana, STEP, 'programa.exe', 'application/x-msdownload', Buffer.from('MZ'));
    expect(exe.statusCode).toBe(415);
    expect(codeOf(exe)).toBe('attachment-type');
    const empty = await up(ana, STEP, 'vacío.txt', 'text/plain', Buffer.alloc(0));
    expect(empty.statusCode).toBeGreaterThanOrEqual(400);
  });

  it('cleans names: shown as uploaded (without folders or dangerous characters), stored with [A-Za-z0-9., _-]', async () => {
    const r = await ana.ok<AttachmentUploadResponse>(up(ana, STEP, '../../etc/Reseña <b>"año"<b>|ñandú?.txt', 'text/plain', Buffer.from('hola')));
    expect(r.attachment.name).toBe('Reseña bañobñandú.txt');
    expect(r.attachment.storedName).toMatch(/^[A-Za-z0-9., _-]+$/);
    expect(r.attachment.storedName).toBe('Resena banobnandu.txt');
    const odd = await ana.ok<AttachmentUploadResponse>(up(ana, STEP, '\u202e\u200bfdp.exe.txt', 'text/plain', Buffer.from('hola')));
    expect(odd.attachment.name).toBe('fdp.exe.txt');
    const file = await ana.get(`/api/attachments/${r.attachment.uid}`);
    expect(String(file.headers['content-disposition'])).toContain(`filename="${r.attachment.storedName}"`);
  });

  it('stores the files in the file storage (zip archives) and the square thumbnails apart, never in the database', async () => {
    const rows = await t.db.kysely.selectFrom('attachments').select(['uid', 'user_id', 'kind', 'stored_size', 'compression', 'object_key', 'thumb_key']).execute();
    const anaUid = (await t.deps.accounts.byUsername(ANA.username))?.uid ?? '';
    expect(rows.length).toBeGreaterThan(5);
    for (const r of rows) {
      expect(r.compression).toBe('zip');
      expect(r.object_key).toMatch(new RegExp(`^users/${anaUid}/documents/[a-f0-9]{64}-[0-9]+-${r.uid}\\.zip$`));
      const o = t.store.objects.get(r.object_key);
      expect(o?.type).toBe('application/zip');
      expect(o?.data.subarray(0, 2).toString('latin1')).toBe('PK');
      expect(o?.data.length).toBe(Number(r.stored_size));
      if (r.thumb_key) {
        expect(r.thumb_key).toMatch(new RegExp(`^users/${anaUid}/thumbnails/[a-f0-9]{64}-[0-9]+-${r.uid}\\.webp$`));
        const th = t.store.objects.get(r.thumb_key);
        expect(await sharp(th?.data).metadata()).toMatchObject({ format: 'webp', width: SIDE, height: SIDE });
      }
    }
  });

  it('answers clearly when the content of a file is missing from the storage, and when the storage is down', async () => {
    const r = await ana.ok<AttachmentUploadResponse>(up(ana, STEP, 'pierde.txt', 'text/plain', Buffer.from('se pierde')));
    const row = await t.db.kysely.selectFrom('attachments').select(['object_key']).where('uid', '=', r.attachment.uid).executeTakeFirstOrThrow();
    const kept = t.store.objects.get(row.object_key);
    t.store.objects.delete(row.object_key);
    const gone = await ana.get(`/api/attachments/${r.attachment.uid}`);
    expect(gone.statusCode).toBe(404);
    expect(codeOf(gone)).toBe('file-missing');
    if (kept) t.store.objects.set(row.object_key, kept);
    // A storage that cannot be reached: 503 with a retry hint, and nothing half-written
    const put = t.store.put.bind(t.store);
    const get = t.store.get.bind(t.store);
    t.store.put = async () => {
      throw new Error('connection refused');
    };
    t.store.get = async () => {
      throw new Error('connection refused');
    };
    try {
      const before = t.store.objects.size;
      const down = await up(ana, STEP, 'caida.txt', 'text/plain', Buffer.from('no llega'));
      expect(down.statusCode).toBe(503);
      expect(codeOf(down)).toBe('storage-unavailable');
      expect(t.store.objects.size).toBe(before);
      expect(await t.db.kysely.selectFrom('attachments').select('uid').where('display_name', '=', 'caida.txt').executeTakeFirst()).toBeUndefined();
      expect(codeOf(await ana.get(`/api/attachments/${r.attachment.uid}`))).toBe('storage-unavailable');
    } finally {
      t.store.put = put;
      t.store.get = get;
    }
    expect((await ana.get(`/api/attachments/${r.attachment.uid}`)).body).toBe('se pierde');
    await ana.ok(ana.del(`/api/attachments/${r.attachment.uid}`));
  });

  it('allocates another key when a conditional upload collides with an existing object', async () => {
    const create = t.store.create.bind(t.store);
    const previous = Buffer.from('existing object');
    let occupied = '';
    const attempt = vi.spyOn(t.store, 'create').mockImplementationOnce(async (key, data, type) => {
      occupied = key;
      await t.store.put(key, previous, 'application/zip');
      return create(key, data, type);
    });
    try {
      const content = Buffer.from('new file');
      const saved = await ana.ok<AttachmentUploadResponse>(up(ana, STEP, 'colision.txt', 'text/plain', content));
      const row = await t.db.kysely.selectFrom('attachments').select('object_key').where('uid', '=', saved.attachment.uid).executeTakeFirstOrThrow();
      expect(row.object_key).not.toBe(occupied);
      expect(await t.store.get(occupied)).toEqual(previous);
      expect((await ana.get(`/api/attachments/${saved.attachment.uid}`)).rawPayload).toEqual(content);
      await ana.ok(ana.del(`/api/attachments/${saved.attachment.uid}`));
    } finally {
      attempt.mockRestore();
      if (occupied) await t.store.delete([occupied]);
    }
  });
});

describe('files of a line', () => {
  it('a line has its own files, with the same kinds and limits as a step', async () => {
    const r = await ana.ok<AttachmentUploadResponse>(upLine(ana, LINE, 'Plano general.png', 'image/png', await png(400, 300)));
    expect(r.attachment).toMatchObject({ kind: 'image', owner: LINE, ownerKind: 'line', thumb: { w: SIDE, h: SIDE }, position: 0 });
    const doc = await ana.ok<AttachmentUploadResponse>(upLine(ana, LINE, 'Resumen.md', 'text/markdown', Buffer.from('# Resumen\n\nTodo en orden.\n')));
    expect(doc.attachment).toMatchObject({ kind: 'markdown', ownerKind: 'line', position: 1 });
    const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    expect(p.attachments.filter((a) => a.ownerKind === 'line' && a.owner === LINE).map((a) => a.name)).toEqual(['Plano general.webp', 'Resumen.md']);
    expect(codeOf(await upLine(ana, uid('sinlinea'), 'x.txt', 'text/plain', Buffer.from('x')))).toBe('line-not-found');
    // A step uid is not a line (and the other way around)
    expect(codeOf(await upLine(ana, STEP, 'x.txt', 'text/plain', Buffer.from('x')))).toBe('line-not-found');
    expect(codeOf(await up(ana, LINE, 'x.txt', 'text/plain', Buffer.from('x')))).toBe('step-not-found');
  });

  it(`refuses more than ${MAX} of a kind on a line`, async () => {
    const line = uid('lineallena');
    const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    await ana.ok(ana.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'line.create', uid: line, line: { name: 'Llena' } }] }));
    for (let i = 0; i < MAX; i++) await ana.ok(upLine(ana, line, `nota ${i}.txt`, 'text/plain', Buffer.from(`nota ${i}`)));
    const extra = await upLine(ana, line, 'sobra.txt', 'text/plain', Buffer.from('sobra'));
    expect(extra.statusCode).toBe(409);
    expect(codeOf(extra)).toBe('attachment-limit');
    // Deleting the line deletes its files (rows and objects)
    const q = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    const mine = q.attachments.filter((a) => a.owner === line).map((a) => a.uid);
    expect(mine.length).toBe(MAX);
    const keys = (await t.db.kysely.selectFrom('attachments').select('object_key').where('uid', 'in', mine).execute()).map((x) => x.object_key);
    await ana.ok(ana.post('/api/plan/edit', { rev: q.rev, ops: [{ op: 'line.delete', uid: line, steps: 'delete' }] }));
    const after = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    expect(after.attachments.some((a) => a.owner === line)).toBe(false);
    for (const k of keys) expect(t.store.objects.has(k)).toBe(false);
  });
});

describe('files and the plan', () => {
  it('lists the files with the plan, reaches other devices and refuses unknown steps', async () => {
    const tablet = await t.login(ANA);
    const p = await tablet.ok<PlanResponse>(tablet.get('/api/plan'));
    expect(p.attachments.filter((a) => a.owner === STEP).length).toBeGreaterThan(3);
    expect(p.storage.used).toBe(p.attachments.reduce((n, a) => n + a.size, 0));
    const r = await ana.ok<AttachmentUploadResponse>(up(ana, STEP, 'otra.txt', 'text/plain', Buffer.from('otra')));
    const d = await tablet.ok<SyncResponse>(tablet.get(`/api/sync?seq=${p.seq}&hash=${p.seqHash}`));
    if (d.reset) throw new Error('unexpected reset');
    expect(d.changes).toEqual([expect.objectContaining({ kind: 'files', added: [expect.objectContaining({ uid: r.attachment.uid })] })]);
    expect(codeOf(await up(ana, uid('noexiste'), 'x.txt', 'text/plain', Buffer.from('x')))).toBe('step-not-found');
    // Another account never reaches them
    const removed = await ana.ok<{ storage: { used: number } }>(ana.del(`/api/attachments/${r.attachment.uid}`));
    expect(removed.storage.used).toBeLessThan(p.storage.used + 10);
    expect((await ana.get(`/api/attachments/${r.attachment.uid}`)).statusCode).toBe(404);
  });

  it('rejects implicit step deletion and warns about attachments on explicit plan replacement', async () => {
    const y = await ana.get('/api/plan/yaml');
    const without = y.body.replace(/\n {6}- uid: "?pasoconarchivos[^\n]*(\n {8}[^\n]*)*/, '');
    expect(without).not.toContain('Contrato de arriendo');
    // Updating a plan must not silently delete a step (or its attachments).
    const unsafe = await ana.post('/api/plan/upload/preview', { text: without, intent: 'modify' });
    expect(unsafe.statusCode).toBe(422);
    expect(codeOf(unsafe)).toBe('upload-intent');
    // Explicitly replacing the complete plan previews the loss before asking for confirmation.
    const p = await ana.ok<UploadPreviewResponse>(ana.post('/api/plan/upload/preview', { text: without, intent: 'replace' }));
    expect(p.intent).toBe('replace');
    expect(p.filesLost).toBeGreaterThan(3);
    expect(p.summary.items.map((i) => i.code)).toContain('files-lost');
  });

  it('deletes the files of a step together with the step (rows and objects)', async () => {
    const p = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    const mine = p.attachments.filter((a) => a.owner === OTHER).map((a) => a.uid);
    expect(mine.length).toBe(MAX + 1);
    const keys = (await t.db.kysely.selectFrom('attachments').select(['object_key', 'thumb_key']).where('uid', 'in', mine).execute()).flatMap((x) => [x.object_key, x.thumb_key ?? '']);
    await ana.ok(ana.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'step.delete', uid: OTHER, detach: true }] }));
    const after = await ana.ok<PlanResponse>(ana.get('/api/plan'));
    expect(after.attachments.some((a) => a.owner === OTHER)).toBe(false);
    for (const u of mine) expect((await ana.get(`/api/attachments/${u}`)).statusCode).toBe(404);
    for (const k of keys.filter(Boolean)) expect(t.store.objects.has(k)).toBe(false);
  });
});

describe('storage per account', () => {
  it('refuses files once the quota is reached', async () => {
    const small = await startApp({ STORAGE_QUOTA_MB: '1', STORAGE_WARN_MB: '1' });
    try {
      const c = await small.login(ANA);
      const p = await c.ok<PlanResponse>(c.get('/api/plan'));
      expect(p.storage).toMatchObject({ quota: 1024 ** 2, warn: 1024 ** 2 });
      const line = uid('l');
      const step = uid('s');
      await c.ok(c.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'line.create', uid: line, line: { name: 'L' } }, { op: 'step.create', uid: step, line, step: { title: 'S' } }] }));
      const text = Buffer.from('a'.repeat(600 * 1024));
      await c.ok(up(c, step, 'uno.txt', 'text/plain', text));
      const r = await up(c, step, 'dos.txt', 'text/plain', text);
      expect(r.statusCode).toBe(413);
      expect(codeOf(r)).toBe('attachment-quota');
    } finally {
      await small.close();
    }
  });
});
