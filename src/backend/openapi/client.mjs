#!/usr/bin/env node
// Action Plan v0.8.3 · a client of the API with no code of the web app and no dependencies (Node 18+:
// global fetch). It walks the sequence of docs/api/README.md (at the root of the project): configuration, sign in, device,
// read the plan with its ETag, a guarded edit with an operation id, its retry (replayed, never applied
// twice), a stale precondition (412), progress, search, the YAML download and the change channel.
//
//   API_BASE=https://plan.example.com API_USER=ana API_PASSWORD='Ejemplo-1234' node client.mjs
//
// Optional: API_DEVICE (a UUID v4 of this installation; generated when absent), API_HEADERS (a JSON
// object of extra headers, e.g. what a test harness needs). Prints one JSON line per step and exits
// with 1 at the first unexpected answer. Never prints the password or the session cookie.

import { randomBytes, randomUUID } from 'node:crypto';

const base = (process.env.API_BASE ?? '').replace(/\/+$/, '');
const user = process.env.API_USER ?? '';
const password = process.env.API_PASSWORD ?? '';
if (!base || !user || !password) {
  console.error('Set API_BASE, API_USER and API_PASSWORD');
  process.exit(2);
}
const extra = process.env.API_HEADERS ? JSON.parse(process.env.API_HEADERS) : {};
const device = process.env.API_DEVICE ?? randomUUID();
let cookie = '';

async function call(method, path, { body, headers = {}, expect = [200] } = {}) {
  const h = { ...extra, ...headers };
  if (cookie) h.cookie = cookie;
  if (body !== undefined) h['content-type'] = 'application/json';
  const r = await fetch(`${base}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = r.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const type = r.headers.get('content-type') ?? '';
  const data = r.status === 204 || r.status === 304 ? null : type.includes('json') ? await r.json() : await r.text();
  if (!expect.includes(r.status)) {
    console.log(JSON.stringify({ step: `${method} ${path}`, ok: false, status: r.status, error: data && data.error ? data.error.code : null }));
    process.exit(1);
  }
  return { status: r.status, data, headers: r.headers };
}

const step = (name, detail) => console.log(JSON.stringify({ step: name, ok: true, ...detail }));
const opId = () => `cli-${randomUUID()}`;
/** A new uid: 64 characters [A-Za-z0-9] from a secure random source (unbiased) */
function newUid() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  while (out.length < 64) for (const b of randomBytes(96)) if (b < 248 && out.length < 64) out += alphabet[b % 62];
  return out;
}

const config = await call('GET', '/api/config');
step('config', { version: config.data.version, yamlMaxBytes: config.data.yamlMaxBytes });

const me = await call('POST', '/api/auth/login', { body: { username: user, password } });
step('login', { username: me.data.user.username });

const dev = await call('POST', '/api/devices', { body: { uuid: device, label: 'API client' } });
step('device', { created: dev.data.created, epoch: dev.data.epoch });
const deviceHeaders = { 'x-device-id': device };

let plan = await call('GET', '/api/plan', { headers: deviceHeaders });
const etag = plan.headers.get('etag');
step('plan', { rev: plan.data.rev, etag });

const again = await call('GET', '/api/plan', { headers: { ...deviceHeaders, 'if-none-match': etag }, expect: [304] });
step('not-modified', { status: again.status });

// A new line with one step, guarded by If-Match and sent with an operation id
const lineUid = newUid();
const stepUid = newUid();
const id = opId();
const edit = { rev: plan.data.rev, ops: [{ op: 'line.create', uid: lineUid, line: { id: 'CLI', name: 'Desde la API' } }, { op: 'step.create', uid: stepUid, line: lineUid, step: { id: 'CLI1', title: 'Paso creado por un cliente externo' } }] };
const first = await call('POST', '/api/plan/edit', { body: edit, headers: { ...deviceHeaders, 'x-op-id': id, 'if-match': etag } });
step('edit', { rev: first.data.rev });

// The same operation again (a lost answer): replayed, not applied twice
const retry = await call('POST', '/api/plan/edit', { body: edit, headers: { ...deviceHeaders, 'x-op-id': id } });
step('retry', { replay: retry.headers.get('x-op-replay'), sameRev: retry.data.rev === first.data.rev });

// A precondition on the old revision: 412, nothing written
const stale = await call('POST', '/api/plan/edit', { body: { rev: first.data.rev, ops: [{ op: 'step.update', uid: stepUid, set: { title: 'Tarde' } }] }, headers: { ...deviceHeaders, 'x-op-id': opId(), 'if-match': etag }, expect: [412] });
step('stale', { status: stale.status, code: stale.data.error.code });

plan = await call('GET', '/api/plan', { headers: deviceHeaders });
const done = await call('POST', '/api/state/intent', { body: { intent: { type: 'check', nodeId: stepUid }, version: plan.data.nodes[stepUid]?.version ?? 0 }, headers: { ...deviceHeaders, 'x-op-id': opId() } });
step('progress', { checked: done.data.records[stepUid]?.checked === true });

const found = await call('GET', `/api/search?q=${encodeURIComponent('cliente externo')}`);
step('search', { results: found.data.results.length, first: found.data.results[0]?.uid === stepUid });

const yaml = await call('GET', '/api/plan/yaml?stamp=2026-11-10_09.30');
step('yaml', { file: /filename="([^"]+)"/.exec(yaml.headers.get('content-disposition') ?? '')?.[1], format: /^format: (\S+)$/m.exec(String(yaml.data))?.[1] ?? null });

const sync = await call('GET', `/api/sync?seq=${plan.data.seq}&hash=${plan.data.seqHash}`);
step('sync', { reset: sync.data.reset, rev: sync.data.rev });

await call('POST', '/api/auth/logout', { expect: [204] });
step('logout', {});
