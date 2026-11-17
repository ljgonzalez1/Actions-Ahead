import type { LightMyRequestResponse } from 'fastify';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseYaml } from '../../shared/core/src/file/yaml.ts';
import { ADMIN, ANA, GATEWAY, startApp, uid, type Client, type TestApp } from './helpers.ts';
import { FORMAT_VERSION } from '@plan/config';

/**
 * REQ_API_GUIDE · REQ_API_CONTRACT: the OpenAPI file (src/backend/openapi, linked from docs/api) is the contract of the real API.
 *  · every documented route exists in the server;
 *  · a session through the HTTP API (sign in, plan, edits with revisions and operation ids, progress,
 *    forced states, YAML, shares, notes, search, drafts, errors) answers what the schemas say, for the
 *    status it answers;
 *  · the example client (src/backend/openapi/client.mjs) (no code of the app, no dependencies) runs end to end against a
 *    listening server.
 */

const here = dirname(fileURLToPath(import.meta.url));
// The contract lives next to the code (src/backend/openapi), inside the build context of the image
const docs = join(here, '..', 'openapi');
type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Schema = { [k: string]: Json };

const spec = (parseYaml(readFileSync(join(docs, 'openapi.yaml'), 'utf8')).doc?.toJS() ?? {}) as { paths: Record<string, Record<string, { responses: Record<string, Schema> }>>; components: { schemas: Record<string, Schema>; responses: Record<string, Schema> } };

/** A small validator of the JSON Schema subset the file uses (type, properties, required, items, enum, const, $ref, allOf, oneOf, pattern) */
function validate(schema: Json, value: unknown, path: string, problems: string[]): void {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return;
  const s = schema as Schema;
  if (typeof s['$ref'] === 'string') {
    const name = s['$ref'].split('/').pop() ?? '';
    validate(spec.components.schemas[name] ?? null, value, path, problems);
    return;
  }
  if (Array.isArray(s['allOf'])) for (const sub of s['allOf']) validate(sub, value, path, problems);
  if (Array.isArray(s['oneOf'])) {
    const ok = s['oneOf'].some((sub) => {
      const p: string[] = [];
      validate(sub, value, path, p);
      return !p.length;
    });
    if (!ok) problems.push(`${path}: matches none of oneOf`);
  }
  if ('const' in s && value !== s['const']) problems.push(`${path}: ${JSON.stringify(value)} is not ${JSON.stringify(s['const'])}`);
  if (Array.isArray(s['enum']) && !s['enum'].includes(value as Json)) problems.push(`${path}: ${JSON.stringify(value)} not in ${JSON.stringify(s['enum'])}`);
  const types = s['type'] === undefined ? null : Array.isArray(s['type']) ? (s['type'] as string[]) : [s['type'] as string];
  if (types) {
    const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value;
    const fits = types.some((t) => t === actual || (t === 'number' && (actual === 'integer' || actual === 'number')));
    if (!fits) {
      problems.push(`${path}: ${actual} is not ${types.join('|')}`);
      return;
    }
  }
  if (typeof value === 'string' && typeof s['pattern'] === 'string' && !new RegExp(s['pattern']).test(value)) problems.push(`${path}: «${value.slice(0, 40)}» does not match ${s['pattern']}`);
  if (Array.isArray(value) && s['items']) value.forEach((v, i) => validate(s['items'] as Json, v, `${path}[${i}]`, problems));
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const o = value as Record<string, unknown>;
    for (const k of (s['required'] as string[] | undefined) ?? []) if (!(k in o)) problems.push(`${path}: missing «${k}»`);
    const props = (s['properties'] ?? {}) as Record<string, Json>;
    for (const [k, sub] of Object.entries(props)) if (k in o && o[k] !== undefined) validate(sub, o[k], `${path}.${k}`, problems);
    if (s['additionalProperties'] && typeof s['additionalProperties'] === 'object') for (const [k, v] of Object.entries(o)) if (!(k in props)) validate(s['additionalProperties'], v, `${path}.${k}`, problems);
  }
}

/** The documented schema of an answer (by route template, method and status); undefined when none is documented */
function schemaOf(route: string, method: string, status: number): { documented: boolean; schema: Json } {
  const op = spec.paths[route]?.[method.toLowerCase()];
  if (!op) throw new Error(`${method} ${route} is not in openapi.yaml`);
  let r = op.responses[String(status)];
  if (!r) return { documented: false, schema: null };
  if (typeof r['$ref'] === 'string') r = spec.components.responses[r['$ref'].split('/').pop() ?? ''] ?? {};
  const content = r['content'] as Record<string, { schema?: Json }> | undefined;
  return { documented: true, schema: content?.['application/json']?.schema ?? null };
}

const checked: string[] = [];
function conform(route: string, method: string, res: LightMyRequestResponse): void {
  const { documented, schema } = schemaOf(route, method, res.statusCode);
  expect(documented, `${method} ${route} answered ${res.statusCode}, which openapi.yaml does not document`).toBe(true);
  if (schema) {
    const problems: string[] = [];
    validate(schema, res.json(), `${method} ${route} ${res.statusCode}`, problems);
    expect(problems).toEqual([]);
  }
  checked.push(`${method} ${route} ${res.statusCode}`);
}

let t: TestApp;
let ana: Client;
const U = { plan: uid('planopenapi'), line: uid('lineopenapi'), a: uid('stepopena'), b: uid('stepopenb') };
const YAML = `format: ${FORMAT_VERSION}\nplan:\n  uid: "${U.plan}"\n  title: Contract\n  start: 2026-11-01\nlines:\n  - uid: "${U.line}"\n    id: L\n    name: Line\n    steps:\n      - { uid: "${U.a}", id: A, title: Buy tickets, deadline: 2026-11-02 }\n      - { uid: "${U.b}", id: B, title: Travel, requires: A }\n`;

beforeAll(async () => {
  t = await startApp({ ALLOWED_HOSTS: '*' });
  ana = await t.login(ANA);
});
afterAll(async () => t.close());

describe('openapi.yaml', () => {
  it('documents only routes the server has (with the same parameters)', () => {
    const missing: string[] = [];
    for (const [route, ops] of Object.entries(spec.paths))
      for (const method of Object.keys(ops)) if (!t.app.hasRoute({ method: method.toUpperCase() as 'GET', url: route.replace(/\{(\w+)\}/g, ':$1') })) missing.push(`${method.toUpperCase()} ${route}`);
    expect(missing).toEqual([]);
    expect(Object.keys(spec.paths).length).toBeGreaterThanOrEqual(30);
  });

  it('every answer of a session conforms to its schema, errors included', async () => {
    conform('/api/health', 'GET', await ana.get('/api/health'));
    conform('/api/config', 'GET', await ana.get('/api/config'));
    conform('/api/auth/me', 'GET', await ana.get('/api/auth/me'));
    conform('/api/auth/login', 'POST', await t.client().post('/api/auth/login', { username: 'ana', password: 'mal' }));
    conform('/api/auth/me', 'GET', await t.client().get('/api/auth/me'));
    conform('/api/auth/session', 'GET', await ana.get('/api/auth/session'));
    conform('/api/auth/session', 'GET', await t.client().get('/api/auth/session'));
    conform('/api/instance', 'GET', await t.client().get('/api/instance'));
    conform('/api/me/activity', 'GET', await ana.get('/api/me/activity'));
    const pre = await ana.post('/api/plan/upload/preview', { files: [{ name: 'tasks.yaml', text: YAML }], route: 'replace' });
    conform('/api/plan/upload/preview', 'POST', pre);
    const token = (pre.json() as { token: string }).token;
    conform('/api/plan/upload/changes', 'GET', await ana.get(`/api/plan/upload/changes?token=${encodeURIComponent(token)}&limit=10`));
    conform('/api/plan/upload/apply', 'POST', await ana.post('/api/plan/upload/apply', { token, confirmations: ['replace-plan', 'lose-content'] }));
    conform('/api/plan/upload/apply', 'POST', await ana.post('/api/plan/upload/apply', { token }));
    conform('/api/plan/upload/preview', 'POST', await ana.post('/api/plan/upload/preview', { files: [{ name: 'tasks.yaml', text: `format: ${FORMAT_VERSION}\nplan: [` }], route: 'modify' }));
    const plan = await ana.get('/api/plan');
    conform('/api/plan', 'GET', plan);
    const p = plan.json() as { rev: number; seq: number; seqHash: string };
    const etag = String(plan.headers['etag']);
    const edit = await ana.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'step.update', uid: U.b, set: { title: 'Travel to Valdivia' } }] }, { 'x-op-id': 'contract-edit-0001', 'if-match': etag });
    conform('/api/plan/edit', 'POST', edit);
    conform('/api/plan/edit', 'POST', await ana.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'step.update', uid: U.b, set: { title: 'Late' } }] }, { 'if-match': etag }));
    conform('/api/plan/edit', 'POST', await ana.post('/api/plan/edit', { rev: p.rev, ops: [{ op: 'step.update', uid: U.b, set: { title: 'Other' } }] }));
    conform('/api/ops/{id}', 'GET', await ana.get('/api/ops/contract-edit-0001'));
    conform('/api/ops/{id}', 'GET', await ana.get('/api/ops/contract-unknown-01'));
    conform('/api/sync', 'GET', await ana.get(`/api/sync?seq=${p.seq}&hash=${p.seqHash}`));
    conform('/api/state/intent', 'POST', await ana.post('/api/state/intent', { intent: { type: 'start', nodeId: U.b }, version: 0 }));
    conform('/api/state/intent', 'POST', await ana.post('/api/state/intent', { intent: { type: 'nope', nodeId: U.b }, version: 0 }));
    const tp = await ana.post('/api/state/transition/preview', { nodeId: U.a, to: 'done', reason: 'They were already bought' });
    conform('/api/state/transition/preview', 'POST', tp);
    const preview = (tp.json() as { preview: { digest: string; exceptionsNeeded: string[] } }).preview;
    conform('/api/state/transition', 'POST', await ana.post('/api/state/transition', { nodeId: U.a, to: 'done', confirmed: [], digest: preview.digest }));
    conform('/api/state/transition', 'POST', await ana.post('/api/state/transition', { nodeId: U.a, to: 'done', confirmed: preview.exceptionsNeeded, digest: preview.digest, reason: 'They were already bought' }));
    conform('/api/state/{uid}/audit', 'GET', await ana.get(`/api/state/${U.a}/audit`));
    conform('/api/search', 'GET', await ana.get('/api/search?q=valdivia'));
    conform('/api/search', 'GET', await ana.get('/api/search?q='));
    const share = await ana.post('/api/shares', { tabs: ['*'] });
    conform('/api/shares', 'POST', share);
    conform('/api/shares/{id}/revoke', 'POST', await ana.post(`/api/shares/${(share.json() as { share: { id: number } }).share.id}/revoke`, {}));
    conform('/api/shares', 'GET', await ana.get('/api/shares'));
    const note = await ana.post('/api/notes', { body: 'Buy the travel insurance' });
    conform('/api/notes', 'POST', note);
    const nuid = (note.json() as { note: { uid: string } }).note.uid;
    conform('/api/notes/{uid}/archive', 'POST', await ana.post(`/api/notes/${nuid}/archive`, {}));
    conform('/api/notes', 'GET', await ana.get('/api/notes?archived=1'));
    conform('/api/notes/{uid}/restore', 'POST', await ana.post(`/api/notes/${nuid}/restore`, {}));
    conform('/api/notes/{uid}/restore', 'POST', await ana.post(`/api/notes/${uid('nobody')}/restore`, {}));
    conform('/api/drafts/{flow}', 'GET', await ana.get('/api/drafts/update'));
    conform('/api/drafts/{flow}', 'PUT', await ana.put('/api/drafts/update', { text: 'Add the insurance', baseRevision: null }));
    conform('/api/drafts/{flow}', 'PUT', await ana.put('/api/drafts/update', { text: 'Other', baseRevision: 0 }));
    conform('/api/client-errors', 'POST', await t.client().post('/api/client-errors', { name: 'TypeError', message: 'x is undefined', scope: 'area', where: 'diagram', page: '/', build: 'test', version: FORMAT_VERSION }));
    conform('/api/admin/error-reports', 'GET', await ana.get('/api/admin/error-reports'));
    const boss = await t.login(ADMIN);
    conform('/api/admin/error-reports', 'GET', await boss.get('/api/admin/error-reports'));
    conform('/api/admin/error-reports', 'PUT', await boss.put('/api/admin/error-reports', { dailyMax: 4 }));
    conform('/api/admin/error-reports', 'PUT', await boss.put('/api/admin/error-reports', { dailyMax: 5000 }));
    conform('/api/admin/error-reports', 'PUT', await boss.put('/api/admin/error-reports', { dailyMax: null }));
    const yaml = await ana.get('/api/plan/yaml');
    expect(yaml.statusCode).toBe(200);
    expect(String(yaml.headers['content-type'])).toContain('application/yaml');
    expect(checked.length).toBeGreaterThanOrEqual(35);
  });

  it('the example client (src/backend/openapi/client.mjs) runs the whole sequence against a listening server, without the app', async () => {
    const address = await t.app.listen({ port: 0, host: '127.0.0.1' });
    const out = await new Promise<{ code: number; stdout: string }>((resolve) => {
      execFile(process.execPath, [join(docs, 'client.mjs')], { env: { ...process.env, API_BASE: address, API_USER: ANA.username, API_PASSWORD: ANA.password, API_HEADERS: JSON.stringify({ 'x-gateway-key': GATEWAY }) }, timeout: 30_000 }, (err, stdout) =>
        resolve({ code: err ? Number((err as { code?: number }).code ?? 1) : 0, stdout }),
      );
    });
    const steps = out.stdout
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { step: string; ok: boolean; [k: string]: unknown });
    expect(out.code, out.stdout).toBe(0);
    expect(steps.map((s) => s.step)).toEqual(['config', 'login', 'device', 'plan', 'not-modified', 'edit', 'retry', 'stale', 'progress', 'search', 'yaml', 'sync', 'logout']);
    expect(steps.find((s) => s.step === 'retry')).toMatchObject({ replay: '1', sameRev: true });
    expect(steps.find((s) => s.step === 'stale')).toMatchObject({ status: 412, code: 'precondition-failed' });
    expect(steps.find((s) => s.step === 'search')).toMatchObject({ first: true });
    expect(steps.find((s) => s.step === 'yaml')).toMatchObject({ file: 'plan.2026-11-10_09.30.yaml', format: FORMAT_VERSION });
    // The password and the session cookie are never printed
    expect(out.stdout).not.toContain(ANA.password);
    expect(out.stdout).not.toMatch(/ap_session=/);
  }, 60_000);
});
