/**
 * Real PostgreSQL + real S3-compatible server + SMTP sink + two independent Fastify instances.
 * Runs only inside qa/compose.yml. Never falls back to production or PGlite.
 * See qa/run.mjs. Each run creates and destroys its own PostgreSQL database and S3 prefix.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { SESSION_COOKIE } from '@plan/config';
import type { AttachmentUploadResponse, PlanResponse, ShareInfo } from '@plan/core';
import { mkdtempSync, rmSync } from 'node:fs';
import { connect as connectTcp } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'kysely';
import nodemailer from 'nodemailer';
import pg, { type Client as PgClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env.ts';
import { connect, type Db } from '../src/db/connection.ts';
import { migrateToLatest } from '../src/db/migrator.ts';
import { buildApp } from '../src/http/app.ts';
import { initInstance } from '../src/services/init.ts';
import { unpack } from '../src/services/attachments/compress.ts';
import { S3Store } from '../src/services/storage/s3.ts';
import { createServices } from '../src/wiring.ts';
import { ADMIN, ANA, Client, GATEWAY, profile, quiet, uid } from './helpers.ts';

const allowed = process.env['QA_REAL_INFRA'] === 'isolated-action-plan-qa-v1';
const expected = { db: 'qa-db', s3: 'http://qa-s3:7070', smtp: 'qa-smtp' };
const gateway = 'http://qa-gateway:8080';
const safe = () => {
  if (!allowed || process.env['QA_DB_HOST'] !== expected.db || process.env['QA_S3_ENDPOINT'] !== expected.s3 ||
      process.env['QA_SMTP_HOST'] !== expected.smtp || process.env['DATABASE_URL'] ||
      process.env['QA_DB_PASSWORD'] !== 'qa-local-postgres-not-production' ||
      process.env['QA_S3_SECRET'] !== 'qa-local-s3-secret-not-production') {
    throw new Error('Refusing to run live infrastructure tests outside disposable QA Compose network');
  }
};
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** `fetch()` (undici) replaces an explicitly supplied Host with the URL authority.
 * For this proxy regression the wire-level Host must actually be localhost:8080;
 * otherwise a correct CSRF check rightly rejects Origin: http://localhost:8080.
 * node:http.request sends the exact Host header and exercises real nginx. */
function requestWithHost(
  path: string, method: 'POST' | 'PUT', headers: Record<string, string>, body?: unknown,
): Promise<{ status: number; headers: IncomingHttpHeaders; text: string }> {
  const data = body === undefined ? '' : JSON.stringify(body);
  // A zero-length body is not JSON. Leaving an inherited application/json header
  // makes Fastify respond with invalid-body (400) before the logout handler runs.
  const wireHeaders: Record<string, string | number> = { ...headers, 'Content-Length': Buffer.byteLength(data) };
  if (body === undefined) {
    for (const key of Object.keys(wireHeaders)) {
      if (key.toLowerCase() === 'content-type') delete wireHeaders[key];
    }
  }
  return new Promise((resolve, reject) => {
    const req = httpRequest(new URL(path, gateway), {
      method,
      headers: wireHeaders,
      timeout: 10_000,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({
        status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('timeout', () => req.destroy(new Error('Gateway response timed out')));
    req.on('error', reject);
    req.end(data);
  });
} 

// In ordinary Vitest no external dependencies are required: this suite is explicitly opt-in.
(allowed ? describe : describe.skip)('real disposable infrastructure: PostgreSQL, S3, SMTP and two APIs', () => {
  let adminPg: PgClient;
  let dbA: Db;
  let dbB: Db;
  let a: Awaited<ReturnType<typeof createServices>>;
  let b: Awaited<ReturnType<typeof createServices>>;
  let serverA: ReturnType<typeof buildApp>;
  let serverB: ReturnType<typeof buildApp>;
  let clientA: Client;
  let clientB: Client;
  let dirA: string;
  let dirB: string;
  let dbName = '';
  let store: S3Store;
  const prefix = `qa-${randomBytes(6).toString('hex')}/`;

  beforeAll(async () => {
    safe();
    // The administrative connection is used ONLY to create/drop a randomized disposable DB.
    adminPg = new pg.Client({ host: expected.db, database: 'postgres', user: 'qa_runner', password: process.env['QA_DB_PASSWORD'] });
    await adminPg.connect();
    dbName = `ap_qa_${randomBytes(10).toString('hex')}`;
    await adminPg.query(`CREATE DATABASE "${dbName}"`);
    dirA = mkdtempSync(join(tmpdir(), 'ap-qa-a-'));
    dirB = mkdtempSync(join(tmpdir(), 'ap-qa-b-'));
    const env = {
      NODE_ENV: 'test', DB_HOST: expected.db, DB_PORT: '5432', DB_NAME: dbName,
      DB_USER: 'qa_runner', DB_PASSWORD: process.env['QA_DB_PASSWORD'], DB_SSL: 'false',
      S3_ENDPOINT: expected.s3, S3_REGION: 'us-east-1', S3_BUCKET: 'action-plan-qa',
      S3_ACCESS_KEY: process.env['QA_S3_ACCESS'], S3_SECRET_KEY: process.env['QA_S3_SECRET'],
      S3_PREFIX: prefix, S3_FORCE_PATH_STYLE: 'true',
      GATEWAY_SECRET: GATEWAY, JWT_SECRET: 'qa-reproducible-only-session-secret-0123456789-abc',
      ADMIN_USERNAME: ADMIN.username, ADMIN_PASSWORD: ADMIN.password,
      INITIAL_USER_USERNAME: ANA.username, INITIAL_USER_PASSWORD: ANA.password,
      LOG_LEVEL: 'silent', IP_COUNTRY_FILE: '', OPS_EARLY_REPLY_MS: '5000',
      ALLOWED_HOSTS: 'localhost,qa-runner,qa-gateway',
    } as NodeJS.ProcessEnv;
    const cfgA = loadConfig({ ...env, DATA_DIR: dirA });
    const cfgB = loadConfig({ ...env, DATA_DIR: dirB });
    dbA = connect(cfgA.db);
    dbB = connect(cfgB.db);
    await migrateToLatest(dbA);
    store = new S3Store(cfgA.s3!);
    await store.ensureReady();
    a = await createServices(cfgA, dbA, quiet, { store });
    b = await createServices(cfgB, dbB, quiet, { store: new S3Store(cfgB.s3!) });
    await initInstance(cfgA, dbA, quiet, a.accounts);
    serverA = buildApp(a);
    serverB = buildApp(b);
    await Promise.all([serverA.listen({ port: 38653, host: '0.0.0.0' }), serverB.listen({ port: 38654, host: '0.0.0.0' })]);
    clientA = new Client(serverA, '10.57.0.2');
    clientB = new Client(serverB, '10.57.0.3');
    await clientA.ok(clientA.post('/api/auth/login', ANA));
    await clientB.ok(clientB.post('/api/auth/login', ANA));
  }, 60_000);

  afterAll(async () => {
    await Promise.allSettled([serverA?.close(), serverB?.close(), a?.worker.stop(), b?.worker.stop()]);
    await Promise.allSettled([dbA?.close(), dbB?.close()]);
    try {
      if (store) {
        await store.delete((await store.list('')).map((x) => x.key));
        expect(await store.list('')).toEqual([]);
      }
    } finally {
      try {
        if (dbName) {
          await adminPg.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1', [dbName]);
          await adminPg.query(`DROP DATABASE IF EXISTS "${dbName}"`);
          expect((await adminPg.query('SELECT 1 FROM pg_database WHERE datname=$1', [dbName])).rowCount).toBe(0);
        }
      } finally {
        await adminPg?.end();
        for (const d of [dirA, dirB]) if (d) rmSync(d, { recursive: true, force: true });
      }
    }
  }, 60_000);

  it('runs actual nginx with a 128 MiB gate, rejects oversize at nginx and accepts concurrent upstream health requests', async () => {
    let health: Response | null = null;
    for (let attempt = 0; attempt < 35; attempt++) {
      try { health = await fetch(gateway + '/gateway-health'); if (health.ok) break; } catch { /* nginx may still be starting */ }
      await pause(200);
    }
    expect(health?.status).toBe(200);
    const upstream = await Promise.all(Array.from({ length: 20 }, () => fetch(gateway + '/api/health')));
    expect(upstream.every((r) => r.status === 200)).toBe(true);

    // Announce >128 MiB. nginx must reject from Content-Length before reading/allocating the body.
    const status = await new Promise<string>((resolve, reject) => {
      const socket = connectTcp({ host: 'qa-gateway', port: 8080 });
      let header = '';
      socket.setTimeout(7000, () => { socket.destroy(); reject(Error('gateway response timed out')); });
      socket.on('connect', () => socket.write('POST /api/plan/upload/preview HTTP/1.1\r\nHost: qa-gateway:8080\r\nContent-Type: application/json\r\nContent-Length: 134217729\r\nConnection: close\r\n\r\n'));
      socket.on('data', (chunk) => { header += chunk.toString('latin1'); if (header.includes('\r\n')) { socket.destroy(); resolve(header.split('\r\n')[0] ?? ''); } });
      socket.on('error', reject);
    });
    expect(status).toMatch(/^HTTP\/1\.[01] 413 /);
    const parserError = await fetch(gateway + '/api/plan/upload/preview', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: `${SESSION_COOKIE}=${clientA.cookie}`, Origin: gateway },
      body: JSON.stringify({ text: 'format: 8\nplan: { title: [oops\n' }),
    });
    expect(parserError.status).toBeGreaterThanOrEqual(400);
    expect(parserError.status).not.toBe(413);
  });

  it('preserves localhost:8080 through real nginx for authenticated writes and CSRF checks', async () => {
    // The QA network is disposable. Set the browser-facing Host explicitly to emulate
    // an ordinary host-browser deployment on port 8080 while exercising real nginx.
    const host = 'localhost:8080';
    const origin = `http://${host}`;
    const headers = { Host: host, Origin: origin, 'Content-Type': 'application/json' };
    const login = await requestWithHost('/api/auth/login', 'POST', headers, ANA);
    expect(login.status, login.text).toBe(200);
    const session = login.headers['set-cookie']?.[0]?.split(';')[0];
    expect(session).toMatch(/^\S+=\S+/);
    const cookieHeaders = { ...headers, Cookie: session! };
    const write = await requestWithHost('/api/me/locale', 'PUT', cookieHeaders, { locale: 'en_GB' });
    expect(write.status, write.text).toBe(200);
    const foreign = await requestWithHost('/api/me/locale', 'PUT', {
      ...cookieHeaders, Origin: 'http://attacker.example.invalid',
    }, { locale: 'en_GB' });
    expect(foreign.status).toBe(403);
    expect(JSON.parse(foreign.text).error.code).toBe('forbidden');
    // Match normal clients: POST logout with a valid empty JSON object.
    const logout = await requestWithHost('/api/auth/logout', 'POST', cookieHeaders, {});
    expect(logout.status, logout.text).toBe(204);
  });

  it('uses PostgreSQL server (not PGlite), current schema and independent connections', async () => {
    expect(dbA.describe).not.toContain('pglite');
    expect((await dbA.kysely.selectFrom('users').select('id').execute()).length).toBeGreaterThan(0);
    const version = await adminPg.query('SHOW server_version');
    expect(version.rows[0]?.server_version).toMatch(/^18\./);
  });

  it('round-trips binary bytes through the real S3 service and deletes only disposable keys', async () => {
    const key = `users/qa-test-${randomBytes(6).toString('hex')}/object-${randomBytes(6).toString('hex')}.bin`;
    const bytes = randomBytes(8192);
    await store.put(key, bytes, 'application/octet-stream');
    expect(await store.get(key)).toEqual(bytes);
    expect((await store.list('users/')).some((o) => o.key === key)).toBe(true);
    await store.delete([key]);
    expect(await store.get(key)).toBeNull();
  });

  it('sends mail only to the isolated SMTP sink (never to the internet)', async () => {
    const transport = nodemailer.createTransport({ host: expected.smtp, port: 1025, secure: false });
    const subject = `AP-QA-${randomBytes(5).toString('hex')}`;
    try {
      const result = await transport.sendMail({ from: 'qa@example.invalid', to: 'sink@example.invalid', subject, text: 'Disposable QA only' });
      expect(result.accepted).toContain('sink@example.invalid');
      let visible = false;
      for (let i = 0; i < 15; i++) {
        const r = await fetch('http://qa-smtp:8025/api/v1/messages');
        expect(r.ok).toBe(true);
        const data = await r.json() as { messages?: Array<{ Subject: string }> };
        visible = data.messages?.some((m) => m.Subject === subject) ?? false;
        if (visible) break;
        await pause(120);
      }
      expect(visible).toBe(true);
    } finally { transport.close(); }
  });

  it('persists state across two real-PostgreSQL API instances; concurrent stale writes cannot both commit', async () => {
    const step = uid('qa-real-step');
    const yaml = `format: 8\nplan: { uid: ${uid('qa-real-plan')}, title: QA real, start: '2026-11-11' }\nlines:\n  - uid: ${uid('qa-real-line')}\n    id: LINE\n    name: Real\n    steps:\n      - { uid: ${step}, id: TASK, title: Real database step }\n`;
    const preview = await clientA.ok<{ token: string }>(clientA.post('/api/plan/upload/preview', { text: yaml }));
    expect((await clientA.post('/api/plan/upload/apply', { text: yaml, token: preview.token })).statusCode).toBe(200);
    const seen = await clientB.ok<{ document?: { lines?: unknown[] } }>(clientB.get('/api/plan'));
    expect(seen.document?.lines?.length).toBe(1);
    const [r1, r2] = await Promise.all([
      clientA.post('/api/state/intent', { intent: { type: 'check', nodeId: step }, version: 0 }),
      clientB.post('/api/state/intent', { intent: { type: 'check', nodeId: step }, version: 0 }),
    ]);
    expect([r1.statusCode, r2.statusCode].sort()).toEqual([200, 409]);
    const state = await clientB.ok<{ nodes: Record<string, { checked: boolean; version: number }> }>(clientB.get('/api/plan'));
    expect(state.nodes[step]).toMatchObject({ checked: true, version: 1 });
  }, 30_000);

  it('AP2_XOR: two API instances compete for one PostgreSQL-backed exclusive resource', async () => {
    const aUid = uid('qa-exclusive-a');
    const bUid = uid('qa-exclusive-b');
    // Keep the existing plan UID and all completed task UIDs. An unrelated
    // full-plan replacement is intentionally confirmation-gated by the API.
    const yaml = `format: 8
plan: { uid: ${uid('qa-real-plan')}, title: QA real, start: '2026-11-11' }
lines:
  - uid: ${uid('qa-real-line')}
    id: LINE
    name: Real
    steps:
      - { uid: ${uid('qa-real-step')}, id: TASK, title: Real database step }
      - { uid: ${aUid}, id: A, title: Operator A, xor: { group: shared-machine } }
      - { uid: ${bUid}, id: B, title: Operator B, xor: { group: shared-machine } }
`;
    const preview = await clientA.ok<{ token: string }>(clientA.post('/api/plan/upload/preview', { text: yaml }));
    expect((await clientA.post('/api/plan/upload/apply', { text: yaml, token: preview.token })).statusCode).toBe(200);
    const request = (client: Client, nodeId: string, phase: 'doing' | null, version: number) =>
      client.post('/api/state/intent', { intent: { type: 'phase', nodeId, phase }, version });
    const results = await Promise.all([request(clientA, aUid, 'doing', 0), request(clientB, bUid, 'doing', 0)]);
    expect(results.every((r) => r.statusCode === 200 || r.statusCode === 409)).toBe(true);
    const viewA = await clientA.ok<{ nodes: Record<string, { phase: string | null }> }>(clientA.get('/api/plan'));
    const viewB = await clientB.ok<{ nodes: Record<string, { phase: string | null }> }>(clientB.get('/api/plan'));
    const owners = [aUid, bUid].filter((key) => viewA.nodes[key]?.phase === 'doing');
    expect(owners).toHaveLength(1);
    expect([aUid, bUid].filter((key) => viewB.nodes[key]?.phase === 'doing')).toEqual(owners);
    const holder = owners[0]!;
    const follower = holder === aUid ? bUid : aUid;
    expect((await request(clientA, holder, null, 1)).statusCode).toBe(200);
    expect((await request(clientB, follower, 'doing', 0)).statusCode).toBe(200);
    const final = await clientA.ok<{ nodes: Record<string, { phase: string | null }> }>(clientA.get('/api/plan'));
    expect(final.nodes[holder]?.phase).not.toBe('doing');
    expect(final.nodes[follower]?.phase).toBe('doing');
  }, 30_000);


  it('S3-compatible service keeps two identical payloads isolated by user prefix and distinct keys', async () => {
    const payload = randomBytes(1024);
    const keyA = `users/qa-u1-${randomBytes(6).toString('hex')}/documents/same.bin`;
    const keyB = `users/qa-u2-${randomBytes(6).toString('hex')}/documents/same.bin`;
    await Promise.all([store.put(keyA, payload, 'application/octet-stream'), store.put(keyB, payload, 'application/octet-stream')]);
    expect(await store.get(keyA)).toEqual(payload);
    expect(await store.get(keyB)).toEqual(payload);
    await store.delete([keyA]);
    expect(await store.get(keyA)).toBeNull();
    expect(await store.get(keyB)).toEqual(payload);
    await store.delete([keyB]);
  });

  it('two API replicas share the authenticated session and one idempotent receipt in PostgreSQL', async () => {
    clientB.cookie = clientA.cookie;
    const first = await clientA.ok<{ user: { uid: string } }>(clientA.get('/api/auth/me'));
    const second = await clientB.ok<{ user: { uid: string } }>(clientB.get('/api/auth/me'));
    expect(first.user.uid).toBe(second.user.uid);
    const payload = { name: `QA multi API ${randomBytes(6).toString('hex')}`, icon: null, color: null };
    const headers = { 'x-op-id': `qa-cross-api-${randomBytes(6).toString('hex')}` };
    const aResult = await clientA.post('/api/tabs', payload, headers);
    expect(aResult.statusCode, aResult.body).toBe(200);
    const bResult = await clientB.post('/api/tabs', payload, headers);
    expect(bResult.statusCode, bResult.body).toBe(200);
    expect(bResult.json()).toEqual(aResult.json());
    expect(bResult.headers['x-op-replay']).toBe('1');
    const aView = await clientA.ok<{ tabs: Array<{ name: string }> }>(clientA.get('/api/plan'));
    const bView = await clientB.ok<{ tabs: Array<{ name: string }> }>(clientB.get('/api/plan'));
    expect(aView.tabs.filter((tab) => tab.name === payload.name)).toHaveLength(1);
    expect(bView.tabs.filter((tab) => tab.name === payload.name)).toHaveLength(1);
  }, 30_000);

  it('the surviving API remains usable after the second API has been stopped', async () => {
    expect((await clientA.get('/api/health')).statusCode).toBe(200);
    expect((await clientB.get('/api/health')).statusCode).toBe(200);
    await serverB.close();
    await b.worker.stop();
    expect((await clientA.get('/api/health')).statusCode).toBe(200);
    expect((await clientA.get('/api/auth/me')).statusCode).toBe(200);
    // A managed host/gateway switch is a distinct scenario, not covered by this in-process test.
  }, 30_000);

  it('rolls back both state and head when real PostgreSQL rejects the change-log write', async () => {
    const line = uid('qa-rollback-line');
    const step = uid('qa-rollback-step');
    const current = await clientA.ok<PlanResponse>(clientA.get('/api/plan'));
    await clientA.ok(clientA.post('/api/plan/edit', { rev: current.rev, ops: [
      { op: 'line.create', uid: line, line: { name: 'PostgreSQL rollback' } },
      { op: 'step.create', uid: step, line, step: { title: 'Transactional state' } },
    ] }));
    const snapshot = () => clientA.ok<PlanResponse>(clientA.get('/api/plan'));
    const before = await snapshot();
    const body = { intent: { type: 'check', nodeId: step }, version: 0 };
    await sql`CREATE FUNCTION qa_reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'qa change log failure' USING ERRCODE = '23514'; END;
    $$`.execute(dbA.kysely);
    try {
      await sql`CREATE TRIGGER qa_reject_change BEFORE INSERT ON changes
        FOR EACH ROW WHEN (NEW.kind = 'state') EXECUTE FUNCTION qa_reject_change()`.execute(dbA.kysely);
      const failed = await clientA.post('/api/state/intent', body);
      expect(failed.statusCode).toBe(500);
      expect(failed.body).not.toContain('qa change log failure');
      const after = await snapshot();
      expect(after.nodes[step]).toBeUndefined();
      expect([after.seq, after.seqHash]).toEqual([before.seq, before.seqHash]);
    } finally {
      await sql`DROP FUNCTION qa_reject_change() CASCADE`.execute(dbA.kysely);
    }
    await clientA.ok(clientA.post('/api/state/intent', body));
    expect((await snapshot()).nodes[step]).toMatchObject({ checked: true, version: 1 });
  }, 30_000);

  it('round-trips a private upload through nginx, the API and the real S3 service', async () => {
    const plan = await clientA.ok<PlanResponse>(clientA.get('/api/plan'));
    const line = uid('qa-file-line');
    const step = uid('qa-file-step');
    await clientA.ok(clientA.post('/api/plan/edit', { rev: plan.rev, ops: [
      { op: 'line.create', uid: line, line: { name: 'File verification' } },
      { op: 'step.create', uid: step, line, step: { title: 'Attach a local file' } },
    ] }));
    const cookie = `${SESSION_COOKIE}=${clientA.cookie}`;
    const contents = 'Local QA attachment · á\nSecond line\n';
    const upload = await fetch(`${gateway}/api/steps/${step}/attachments`, {
      method: 'POST', headers: { Cookie: cookie, Origin: gateway, 'Content-Type': 'text/plain', 'X-File-Name': 'qa-local.txt' }, body: contents,
    });
    expect(upload.status).toBe(200);
    const { attachment } = await upload.json() as AttachmentUploadResponse;
    const downloadUrl = `${gateway}/api/attachments/${attachment.uid}`;
    const download = await fetch(downloadUrl, { headers: { Cookie: cookie } });
    expect(download.status).toBe(200);
    expect(await download.text()).toBe(contents);
    expect((await fetch(downloadUrl)).status).toBe(401);
    const row = await dbA.kysely.selectFrom('attachments').select('object_key').where('uid', '=', attachment.uid).executeTakeFirstOrThrow();
    const object = await store.get(row.object_key);
    expect(object).not.toBeNull();
    expect((await unpack(object!)).toString('utf8')).toBe(contents);
  }, 30_000);

  it.runIf(process.env['QA_BROWSER_E2E'] === '1')('serves the built React app and its service worker through nginx in Chromium', async () => {
    await clientA.ok(clientA.put('/api/me/profile', profile('browser', { email: 'browser@example.invalid' })));
    await clientA.ok(clientA.put('/api/me/locale', { locale: 'es_CL' }));
    await clientA.ok(clientA.put('/api/me/prefs', { setup: 'done' }));
    const { share } = await clientA.ok<{ share: ShareInfo }>(clientA.post('/api/shares', { tabs: ['*'], label: 'Chromium QA' }));
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const browser = spawn(process.execPath, ['qa/browser-e2e.mjs'], {
      cwd: root,
      env: {
        QA_REAL_INFRA: 'isolated-action-plan-qa-v1', QA_SMTP_HOST: expected.smtp,
        QA_BROWSER_USER: ANA.username, QA_BROWSER_PASSWORD: ANA.password,
        QA_BROWSER_ADMIN_USER: ADMIN.username, QA_BROWSER_ADMIN_PASSWORD: ADMIN.password,
        QA_BROWSER_SHARE: share.token,
      },
      stdio: 'inherit',
      timeout: 110_000,
    });
    const [exit, signal] = await once(browser, 'exit');
    expect(exit, `Browser QA exited with signal ${signal ?? 'none'}`).toBe(0);
  }, 120_000);

});
