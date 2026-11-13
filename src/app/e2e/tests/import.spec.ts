import { readFileSync } from 'node:fs';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { apiAs, opId } from './support.ts';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

/**
 * REQ_UPLOAD_YAML and the AI flow: a plan file comes as «.yaml» or «.yml» (what the app asks for)
 * and, without saying so, also as «.txt» or «.yaml.txt» (what Notepad saves); anything else is
 * refused with the reason.
 */

/** Real uids are random (64 letters and digits); the format is the version of the app */
const uid = () => Array.from({ length: 64 }, () => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[Math.floor(Math.random() * 62)]).join('');
const plan = (title: string) => `format: ${pkg.version}\nplan:\n  uid: ${uid()}\n  title: ${title}\n  start: 2026-11-01\nlines:\n  - name: Try the upload\n    steps:\n      - { id: A, title: First step }\n`;

// One session for the file: signing in is rate limited per address at the gateway
let ctx: APIRequestContext;
test.beforeAll(async () => {
  ctx = await apiAs();
});
test.afterAll(async () => ctx.dispose());

for (const name of ['tasks.yaml', 'tasks.yml', 'plan.yaml.txt', 'archivo.txt']) {
  test(`the importer reads «${name}»`, async () => {
    const r = await ctx.post('/api/plan/upload/preview', { data: { fileName: name, text: plan(`From ${name}`), intent: 'replace' }, headers: opId('preview') });
    expect(r.status(), await r.text()).toBe(200);
    expect(((await r.json()) as { token?: string }).token).toBeTruthy();
  });
}

for (const name of ['plan.pdf', 'plan.docx', 'plan.json']) {
  test(`the importer refuses «${name}» and says why`, async () => {
    const r = await ctx.post('/api/plan/upload/preview', { data: { fileName: name, text: plan('No'), intent: 'replace' }, headers: opId('preview') });
    expect(r.status()).toBe(400);
    expect(((await r.json()) as { error?: { code?: string } }).error?.code ?? '').toBe('upload-extension');
  });
}
