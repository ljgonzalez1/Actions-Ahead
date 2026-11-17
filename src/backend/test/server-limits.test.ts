import type { PlanResponse, UploadPreviewResponse } from '@plan/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readMultipart, splitMultipart } from '../src/http/input.ts';
import { ADMIN, ANA, codeOf, startApp, uid, type Client, type TestApp } from './helpers.ts';
import { FORMAT_VERSION } from '@plan/config';

/**
 * Server area · the import matrix (REQ_IMPORT_QA, REQ_LIMIT_YAML, REQ_LIMIT_NGINX server side,
 * REQ_YAML_PARTS_IMPORT): bytes counted before decoding (exactly the limit passes, one byte more is
 * refused, multibyte text), nodes per file (10,000 / 16,384 / 16,385), nodes of the combined plan, and
 * parts out of order, repeated, missing, truncated and foreign. The revision never moves on a refusal.
 */

const MIB64 = 67_108_864;
const PLAN = uid('planlimits');
const DELIVERY = 'entregalimites00001';

const multipart = (files: Array<{ name: string; data: Buffer | string }>, fields: Record<string, string> = {}): { body: Buffer; type: string } => {
  const b = 'LimitsBoundary0123456789';
  const out: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) out.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  for (const f of files) {
    out.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${f.name}"\r\n\r\n`));
    out.push(Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data));
    out.push(Buffer.from('\r\n'));
  }
  out.push(Buffer.from(`--${b}--\r\n`));
  return { body: Buffer.concat(out), type: `multipart/form-data; boundary=${b}` };
};

/** A plan of `n` steps in one line */
const planOf = (n: number, title = 'Limits'): string => {
  const steps = Array.from({ length: n }, (_, i) => `      - { id: S${i}, title: Step ${i} }`).join('\n');
  return `format: ${FORMAT_VERSION}\nplan:\n  uid: "${PLAN}"\n  title: ${title}\n  start: 2026-11-01\nlines:\n  - uid: "${uid('linebig')}"\n    id: L\n    name: Line\n    steps:\n${steps}\n`;
};

/** One part of a delivery: header, steps of the line and the footer as the last key */
const partOf = (index: number, total: number, from: number, count: number, delivery = DELIVERY): string => {
  const steps = Array.from({ length: count }, (_, i) => `      - { id: S${from + i}, title: Step ${from + i} }`).join('\n');
  return `format: ${FORMAT_VERSION}\npart: { plan: ${PLAN}, delivery: ${delivery}, name: plan, index: ${index}, total: ${total} }\nplan:\n  uid: "${PLAN}"\n  title: Limits\n  start: 2026-11-01\nlines:\n  - uid: "${uid('linebig')}"\n    id: L\n    name: Line\n    steps:\n${steps}\nend: { delivery: ${delivery}, index: ${index}, total: ${total}, steps: ${count} }\n`;
};

describe('readMultipart · bytes counted as they arrive (no decoding, no parsing)', () => {
  async function* chunked(buf: Buffer, size = 1 << 20) {
    for (let i = 0; i < buf.length; i += size) yield buf.subarray(i, i + size);
  }
  const limits = { maxBodyBytes: 134_217_728, maxFileBytes: MIB64, maxParts: 264 };

  it('accepts exactly 67,108,864 bytes of YAML and refuses one byte more, naming the file', async () => {
    const exact = multipart([{ name: 'tasks.yaml', data: Buffer.alloc(MIB64, 0x23) }]);
    const parts = await readMultipart(chunked(exact.body), exact.type, limits);
    expect(parts[0]?.data.length).toBe(MIB64);
    const over = multipart([{ name: 'tasks.yaml', data: Buffer.alloc(MIB64 + 1, 0x23) }]);
    await expect(readMultipart(chunked(over.body), over.type, limits)).rejects.toMatchObject({ status: 413, code: 'upload-too-large', extra: { params: { max: MIB64, file: 'tasks.yaml' } } });
  });

  it('counts the sum of the parts, and stops reading early past what any YAML could need', async () => {
    const half = MIB64 / 2;
    const two = multipart([
      { name: 'plan.part1.yaml', data: Buffer.alloc(half, 0x23) },
      { name: 'plan.part2.yaml', data: Buffer.alloc(half + 1, 0x23) },
    ]);
    await expect(readMultipart(chunked(two.body), two.type, limits)).rejects.toMatchObject({ code: 'upload-too-large', extra: { params: { file: 'plan.part2.yaml' } } });
    let read = 0;
    async function* huge() {
      for (let i = 0; i < 200; i++) {
        read++;
        yield Buffer.alloc(1 << 20, 0x23);
      }
    }
    await expect(readMultipart(huge(), 'multipart/form-data; boundary=x', limits)).rejects.toMatchObject({ code: 'upload-too-large' });
    expect(read).toBeLessThan(70);
    await expect(readMultipart(huge(), 'multipart/form-data; boundary=x', { ...limits, maxBodyBytes: 4 << 20 })).rejects.toMatchObject({ status: 413, code: 'request-too-large' });
  });

  it('measures multibyte text in bytes (ñ is two)', () => {
    const text = 'ñ'.repeat(10);
    const m = multipart([{ name: 'a.yaml', data: text }]);
    const b = 'LimitsBoundary0123456789';
    expect(splitMultipart(m.body, b, { maxParts: 4, maxFileBytes: 20 })[0]?.data.length).toBe(20);
    expect(() => splitMultipart(m.body, b, { maxParts: 4, maxFileBytes: 19 })).toThrow(/larger than 19/);
  });
});

describe('the import matrix through the HTTP API', () => {
  let t: TestApp;
  let small: TestApp;
  let ana: Client;
  let tiny: Client;
  const rev = async (c: Client) => (await c.ok<PlanResponse>(c.get('/api/plan'))).rev;
  const previewParts = (c: Client, files: Array<{ name: string; text: string }>, route = 'replace') => c.post('/api/plan/upload/preview', { files, route });
  let n = 0;
  /** Previews are rate-limited per account: every case runs on a fresh account */
  const fresh = async (app: TestApp): Promise<Client> => {
    const admin = await app.login(ADMIN);
    const name = `prueba${n++}`;
    await admin.ok(admin.post('/api/admin/users', { username: name, password: 'Test-pass-12345' }));
    return app.login({ username: name, password: 'Test-pass-12345' });
  };

  beforeAll(async () => {
    t = await startApp();
    ana = await t.login(ANA);
    // Small limits to check the edges of the combined plan and of the bytes without building huge plans
    small = await startApp({ MAX_UPLOAD_BYTES: '20000', PLAN_STEPS_MAX: '100', GATEWAY_BODY_MAX: '1m' });
    tiny = await small.login(ANA);
  }, 60_000);
  afterAll(async () => {
    await t.close();
    await small.close();
  });

  it('nodes per file: 10,000 and 16,384 are accepted, 16,385 is refused naming the file', async () => {
    const c = await fresh(t);
    const before = await rev(c);
    const ok10k = await previewParts(c, [{ name: 'tasks.yaml', text: planOf(10_000) }]);
    expect(ok10k.statusCode).toBe(200);
    const ok = await previewParts(c, [{ name: 'tasks.yaml', text: planOf(16_384) }]);
    expect(ok.statusCode).toBe(200);
    expect((ok.json() as UploadPreviewResponse).stats.steps).toBe(16_384);
    const over = await previewParts(c, [{ name: 'grande.yaml', text: planOf(16_385) }]);
    expect(over.statusCode).toBe(422);
    expect(codeOf(over)).toBe('plan-limit');
    expect((over.json() as { error: { params: Record<string, unknown> } }).error.params).toMatchObject({ scope: 'file', max: 16_384, count: 16_385, file: 'grande.yaml' });
    expect(await rev(c)).toBe(before);
  }, 60_000);

  it('a delivery in small parts (a plan that would fit in one file) gives the same preview as the single file, in any order', async () => {
    const c = await fresh(t);
    const one = (await previewParts(c, [{ name: 'tasks.yaml', text: planOf(30) }])).json() as UploadPreviewResponse;
    const parts = [
      { name: 'plan.part3.yaml', text: partOf(3, 3, 20, 10) },
      { name: 'plan.part1.yaml', text: partOf(1, 3, 0, 10) },
      { name: 'plan.part2.yaml.txt', text: partOf(2, 3, 10, 10) },
    ];
    const split = (await previewParts(c, parts)).json() as UploadPreviewResponse;
    expect(split.files).toEqual(['plan.part1.yaml', 'plan.part2.yaml', 'plan.part3.yaml']);
    expect(split.stats).toEqual(one.stats);
    // Steps written without a uid get a fresh one each: compare by kind, key and operation
    const shape = (p: UploadPreviewResponse) => (p.manifest?.items ?? []).map((i) => `${i.kind}:${i.id}:${i.op}:${i.fields.join(',')}`).sort();
    expect(shape(split)).toEqual(shape(one));
  });

  it('parts repeated, missing, truncated or of another delivery are refused before anything is written', async () => {
    const c = await fresh(t);
    const before = await rev(c);
    const p1 = { name: 'plan.part1.yaml', text: partOf(1, 2, 0, 5) };
    const p2 = { name: 'plan.part2.yaml', text: partOf(2, 2, 5, 5) };
    expect(codeOf(await previewParts(c, [p1, { ...p1, name: 'PLAN.part1.yml' }]))).toBe('upload-parts');
    expect(codeOf(await previewParts(c, [p1, { name: 'plan.part3.yaml', text: partOf(3, 3, 10, 5) }]))).toBe('upload-parts');
    const cut = await previewParts(c, [p1, { ...p2, text: p2.text.replace(/end: .*\n$/, '') }]);
    expect(codeOf(cut)).toBe('plan-invalid');
    expect((cut.json() as { error: { issues: Array<{ code: string; file?: string }> } }).error.issues.some((i) => i.code === 'part-footer-missing' && i.file === 'plan.part2.yaml')).toBe(true);
    const foreign = await previewParts(c, [p1, { ...p2, text: partOf(2, 2, 5, 5, 'otraentrega0000000001') }]);
    expect(codeOf(foreign)).toBe('plan-invalid');
    expect((foreign.json() as { error: { issues: Array<{ code: string }> } }).error.issues.some((i) => i.code === 'part-foreign')).toBe(true);
    expect(await rev(c)).toBe(before);
    // Fixed: the valid set is applied once
    const ok = (await previewParts(c, [p2, p1])).json() as UploadPreviewResponse;
    expect((await c.post('/api/plan/upload/apply', { token: ok.token })).statusCode).toBe(200);
    expect(await rev(c)).toBe(before + 1);
  });

  it('the combined plan: the configured maximum is accepted, one node more is refused (scope plan)', async () => {
    const before = await rev(tiny);
    const ok = await previewParts(tiny, [
      { name: 'plan.part1.yaml', text: partOf(1, 2, 0, 50) },
      { name: 'plan.part2.yaml', text: partOf(2, 2, 50, 50) },
    ]);
    expect(ok.statusCode).toBe(200);
    const over = await previewParts(tiny, [
      { name: 'plan.part1.yaml', text: partOf(1, 2, 0, 50) },
      { name: 'plan.part2.yaml', text: partOf(2, 2, 50, 51) },
    ]);
    expect(codeOf(over)).toBe('plan-limit');
    expect((over.json() as { error: { params: Record<string, unknown> } }).error.params).toMatchObject({ scope: 'plan', max: 100 });
    expect(await rev(tiny)).toBe(before);
  });

  it('bytes over HTTP: exactly MAX_UPLOAD_BYTES passes (multibyte), one more is refused; the transport limit has its own code', async () => {
    const c = await fresh(small);
    const head = `format: ${FORMAT_VERSION}\nplan:\n  uid: "${PLAN}"\n  title: Limits\n  start: 2026-11-01\nlines: []\n`;
    // Pad with «ñ» (two bytes each) up to exactly 20,000 bytes
    const room = 20_000 - Buffer.byteLength(head) - 3;
    const exact = `${head}# ${'ñ'.repeat(Math.floor(room / 2))}${room % 2 ? 'x' : ''}\n`;
    expect(Buffer.byteLength(exact)).toBe(20_000);
    const m1 = multipart([{ name: 'tasks.yaml', data: exact }], { route: 'replace' });
    expect((await c.send('POST', '/api/plan/upload/preview', m1.body, { 'content-type': m1.type })).statusCode).toBe(200);
    const m2 = multipart([{ name: 'tasks.yaml', data: `${exact}x` }], { route: 'replace' });
    const r2 = await c.send('POST', '/api/plan/upload/preview', m2.body, { 'content-type': m2.type });
    expect(r2.statusCode).toBe(413);
    expect(codeOf(r2)).toBe('upload-too-large');
    // The same limit for JSON and for pasted text
    expect(codeOf(await c.post('/api/plan/upload/preview', { text: `${exact}x`, route: 'replace' }))).toBe('upload-too-large');
    const m3 = multipart([{ name: 'tasks.yaml', data: Buffer.alloc(1100 * 1024, 0x23) }]);
    const r3 = await c.send('POST', '/api/plan/upload/preview', m3.body, { 'content-type': m3.type });
    expect(r3.statusCode).toBe(413);
    expect(codeOf(r3)).toBe('request-too-large');
  });

  it('64 MiB and one byte more through the real limit is refused before parsing, and the revision stays', async () => {
    const before = await rev(ana);
    const m = multipart([{ name: 'enorme.yaml', data: Buffer.alloc(MIB64 + 1, 0x23) }], { route: 'replace' });
    const r = await ana.send('POST', '/api/plan/upload/preview', m.body, { 'content-type': m.type });
    expect(r.statusCode).toBe(413);
    expect((r.json() as { error: { code: string; params: Record<string, unknown> } }).error).toMatchObject({ code: 'upload-too-large', params: { max: MIB64, file: 'enorme.yaml' } });
    expect(await rev(ana)).toBe(before);
  }, 60_000);
});
