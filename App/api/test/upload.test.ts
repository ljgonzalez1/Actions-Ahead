import type { PlanChangeResponse, PlanResponse, UploadChangePage, UploadPreviewResponse } from '@plan/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partYaml } from '../../shared/core/test/partFixture.ts';
import { ADMIN, ANA, codeOf, startApp, type Client, type TestApp } from './helpers.ts';

/**
 * Uploads of v7: the two routes (replace / modify) with the double confirmation of a replacement
 * (APP_RUTAS_REEMPLAZAR_MODIFICAR, APP_REEMPLAZO_*), and plans in several files (APP_YAML_*).
 */

let t: TestApp;
let ana: Client;
beforeAll(async () => {
  // A small limit, to check that the parts count together
  t = await startApp({ MAX_UPLOAD_BYTES: '16000' });
  ana = await t.login(ANA);
});
afterAll(async () => t.close());

// Real uids are random: two plans never differ in a few characters (those would be taken as a typo)
const PLAN_A = 'Ak3v9QpL2xZr7TmW4nBc8YdE1sFh6GjU0oIiKlMnOpQrStUvWxYz0123456789ab';
const PLAN_B = 'zZ9yY8xX7wW6vV5uU4tT3sS2rR1qQ0pPoOnNmMlLkKjJiIhHgGfFeEdDcCbBaA98';
const head = (plan: string, title: string) => `format: 8\nplan:\n  uid: ${plan}\n  title: ${title}\n  start: 2026-11-01\n`;

const part1 = (plan = PLAN_A) => `${head(plan, 'Mudanza')}lines:
  - id: CAJ
    name: Cajas
    steps:
      - { id: CAJ1, title: Comprar cajas }
      - { id: CAJ2, title: Embalar la cocina, requires: CAJ1 }
`;
const part2 = (plan = PLAN_A) => `${head(plan, 'Mudanza')}lines:
  - id: CAJ
    name: Cajas
    steps:
      - { id: CAJ3, title: Embalar los libros, requires: CAJ2 }
  - id: FLE
    name: Flete
    goal: FLE1
    steps:
      - { id: FLE1, type: milestone, title: Flete listo, requires: CAJ3 }
`;
const other = `${head(PLAN_B, 'Otro plan')}lines:
  - id: VIA
    name: Viaje
    steps:
      - { id: VIA1, title: Comprar pasajes }
`;
const files = (...list: Array<[string, string]>) => list.map(([name, text]) => ({ name, text }));
const numbered = (body: string, index: number) => partYaml(body, PLAN_A, 'plan', index, 2, 2);

const preview = (body: Record<string, unknown>) => ana.post('/api/plan/upload/preview', body);
async function upload(body: Record<string, unknown>, confirmations?: string[]) {
  const p = await ana.ok<UploadPreviewResponse>(preview(body));
  return ana.post('/api/plan/upload/apply', { ...body, token: p.token, ...(confirmations ? { confirmations } : {}) });
}
const plan = () => ana.ok<PlanResponse>(ana.get('/api/plan'));

describe('plans in several files', () => {
  it('a new account takes a plan in parts (any order chosen, .yaml and .yml), without confirmations', async () => {
    const body = { files: files(['Plan.PART2.yml', numbered(part2(), 2)], ['plan.part1.yaml', numbered(part1(), 1)]), intent: 'replace' };
    const p = await ana.ok<UploadPreviewResponse>(preview(body));
    expect(p.files).toEqual(['plan.part1.yaml', 'Plan.PART2.yml']);
    expect(p.intent).toBe('replace');
    // Empty plan: nothing to lose, no double confirmation (APP_REEMPLAZO_EXCEPCION)
    expect(p.replace).toMatchObject({ confirm: false, lines: 0 });
    expect(p.bytes).toBe(body.files.reduce((bytes, file) => bytes + Buffer.byteLength(file.text), 0));
    const r = await ana.post('/api/plan/upload/apply', { ...body, token: p.token });
    expect(r.statusCode).toBe(200);
    const doc = (await plan()).document;
    expect(doc?.lines.map((l) => [l.id, l.steps.map((s) => s.id)])).toEqual([
      ['CAJ', ['CAJ1', 'CAJ2', 'CAJ3']],
      ['FLE', ['FLE1']],
    ]);
  });

  it('refuses other extensions, foreign names, gaps and repeats (front and back apply the same rules)', async () => {
    expect(codeOf(await preview({ files: files(['plan.txt', part1()]), intent: 'modify' }))).toBe('upload-extension');
    expect(codeOf(await preview({ files: files(['plan.part1.yaml', part1()], ['plan.part2.json', part2()]), intent: 'modify' }))).toBe('upload-extension');
    expect(codeOf(await preview({ files: files(['plan.part1.yaml', part1()], ['otro.part2.yaml', part2()]), intent: 'modify' }))).toBe('upload-names');
    const gap = await preview({ files: files(['plan.part1.yaml', part1()], ['plan.part3.yaml', part2()]), intent: 'modify' });
    expect(codeOf(gap)).toBe('upload-parts');
    expect((gap.json() as { error: { params: Record<string, string> } }).error.params).toEqual({ missing: '2' });
    expect(codeOf(await preview({ files: files(['plan.part1.yaml', part1()], ['plan.part1.yml', part2()]), intent: 'modify' }))).toBe('upload-parts');
  });

  it('problems name the file, with the line inside it', async () => {
    const broken = numbered(part2(), 2).replace('requires: CAJ3', 'requires: NOPE');
    const r = await preview({ files: files(['plan.part1.yaml', numbered(part1(), 1)], ['plan.part2.yaml', broken]), intent: 'modify' });
    expect(r.statusCode).toBe(422);
    const issue = (r.json() as { error: { issues: Array<{ code: string; file?: string; line?: number }>; llm: string } }).error;
    expect(issue.issues.find((i) => i.code === 'ref-unknown')).toMatchObject({ file: 'plan.part2.yaml', line: 16 });
    expect(issue.llm).toContain('plan.part2.yaml, line 16');
  });

  it('the parts count together against the largest plan (MAX_UPLOAD_BYTES)', async () => {
    const pad = (text: string) => `${text}# ${'x'.repeat(9000)}\n`;
    // Each part fits (16 kB), both together do not
    const r = await preview({ files: files(['plan.part1.yaml', pad(part1())], ['plan.part2.yaml', pad(part2())]), intent: 'modify' });
    expect(r.statusCode).toBe(413);
    expect(codeOf(r)).toBe('upload-too-large');
  });
});

describe('replacing and modifying', () => {
  beforeAll(async () => {
    // Another account: previews are limited per account (RATE_LIMITS.yamlUploads)
    const admin = await t.login(ADMIN);
    await admin.ok(admin.post('/api/admin/users', { username: 'bea', password: 'Bea-pass-12345' }));
    ana = await t.login({ username: 'bea', password: 'Bea-pass-12345' });
    await upload({ files: files(['plan.part1.yaml', numbered(part1(), 1)], ['plan.part2.yaml', numbered(part2(), 2)]), intent: 'replace' });
  });

  it('a plan with content is replaced only with both confirmations', async () => {
    const body = { files: files(['otro.yaml', other]), intent: 'replace' };
    const p = await ana.ok<UploadPreviewResponse>(preview(body));
    expect(p.replace).toMatchObject({ confirm: true, lines: 2, steps: 4 });
    const none = await ana.post('/api/plan/upload/apply', { ...body, token: p.token });
    expect(codeOf(none)).toBe('replace-unconfirmed');
    const one = await ana.post('/api/plan/upload/apply', { ...body, token: p.token, confirmations: ['replace-plan'] });
    expect(codeOf(one)).toBe('replace-unconfirmed');
    expect((await plan()).document?.plan.uid).toBe(PLAN_A);
    const both = await ana.post('/api/plan/upload/apply', { ...body, token: p.token, confirmations: ['replace-plan', 'lose-content'] });
    expect(both.statusCode).toBe(200);
    expect((await plan()).document?.plan.uid).toBe(PLAN_B);
  });

  it('«modify» refuses another plan, and «replace» refuses a file of some lines', async () => {
    const r = await preview({ files: files(['plan.yaml', part1()]), intent: 'modify' });
    expect(codeOf(r)).toBe('upload-intent');
    expect((r.json() as { error: { params: Record<string, string> } }).error.params).toEqual({ expected: 'replace' });
    const lines = `format: 8\nmode: lines\nlines:\n  - id: VIA\n    name: Viaje\n    steps:\n      - { id: VIA1, title: Comprar pasajes baratos }\n`;
    const r2 = await preview({ files: files(['cambios.yaml', lines]), intent: 'replace' });
    expect(codeOf(r2)).toBe('upload-intent');
    // The same file modifies the plan
    const ok = await upload({ files: files(['cambios.yaml', lines]), intent: 'modify' });
    expect(ok.statusCode).toBe(200);
    expect((await plan()).document?.lines[0]?.steps[0]?.title).toBe('Comprar pasajes baratos');
  });

  it('a preview is valid only for what it previewed (another intent needs another preview)', async () => {
    const body = { files: files(['otro.yaml', other.replace('Comprar pasajes', 'Comprar los pasajes')]), intent: 'modify' };
    const p = await ana.ok<UploadPreviewResponse>(preview(body));
    const r = await ana.post('/api/plan/upload/apply', { ...body, intent: 'replace', token: p.token, confirmations: ['replace-plan', 'lose-content'] });
    expect(codeOf(r)).toBe('upload-token');
  });

  it('confirmations are checked', async () => {
    const body = { files: files(['otro.yaml', other]), intent: 'replace' };
    const p = await ana.ok<UploadPreviewResponse>(preview(body));
    expect(codeOf(await ana.post('/api/plan/upload/apply', { ...body, token: p.token, confirmations: ['yes'] }))).toBe('invalid-body');
    expect(codeOf(await ana.post('/api/plan/upload/apply', { ...body, token: p.token, intent: 'both' }))).toBe('invalid-body');
  });

  it('without an intent (tools, older apps) a different plan is a replacement and needs the confirmations', async () => {
    const r = await upload({ fileName: 'tasks.yaml', text: part1() });
    expect(codeOf(r)).toBe('replace-unconfirmed');
    const ok = await upload({ fileName: 'tasks.yaml', text: part1() }, ['replace-plan', 'lose-content']);
    expect(ok.statusCode).toBe(200);
    const res = (await ok.json()) as PlanChangeResponse;
    expect(res.rev).toBeGreaterThan(0);
    // The same plan again: a modification (no confirmations)
    expect((await upload({ fileName: 'tasks.yaml', text: part1().replace('Comprar cajas', 'Comprar cajas grandes') })).statusCode).toBe(200);
  });
});

it('pages the exact approved changes, including generated UIDs, and rejects a changed byte digest', async () => {
  const admin = await t.login(ADMIN);
  const credentials = { username: 'caro', password: 'Caro-pass-12345' };
  await admin.ok(admin.post('/api/admin/users', credentials));
  const client = await t.login(credentials);
  const text = `${head(PLAN_A, 'Paged preview')}lines:\n  - id: BIG\n    name: Big\n    steps:\n${Array.from({ length: 93 }, (_, index) => `      - { id: S${index + 1}, title: Step ${index + 1} }\n`).join('')}`;
  const body = { text, intent: 'replace' };
  const preview = await client.ok<UploadPreviewResponse>(client.post('/api/plan/upload/preview', body));
  const items: UploadChangePage['items'] = [];
  for (let offset: number | null = 0; offset !== null;) {
    const page: UploadChangePage = await client.ok<UploadChangePage>(client.post('/api/plan/upload/details', { token: preview.token, offset }));
    expect(page.offset).toBe(offset);
    items.push(...page.items);
    offset = page.next;
  }
  expect(items).toHaveLength(preview.detailCount);
  const steps = items.filter((item) => item.target === 'step');
  expect(steps).toHaveLength(93);
  expect(steps.at(-1)).toMatchObject({ kind: 'create', label: 'Step 93', fields: expect.arrayContaining([{ name: 'title', after: 'Step 93' }]) });
  expect(codeOf(await ana.post('/api/plan/upload/details', { token: preview.token, offset: 0 }))).toBe('upload-token');
  const base64 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]).toString('base64');
  expect(codeOf(await client.post('/api/plan/upload/apply', { base64, intent: 'replace', token: preview.token }))).toBe('upload-token');
  await client.ok(client.post('/api/plan/upload/apply', { ...body, token: preview.token }));
  const plan = await client.ok<PlanResponse>(client.get('/api/plan'));
  expect(plan.document.lines[0]?.steps.map((step) => step.uid)).toEqual(steps.map((step) => step.uid));
  expect(codeOf(await client.post('/api/plan/upload/details', { token: preview.token, offset: 0 }))).toBe('upload-token');
});
