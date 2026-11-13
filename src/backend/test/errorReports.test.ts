import { ERROR_REPORTS } from '@plan/config';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { clientSeverity } from '../src/http/routes/errors.ts';
import { AppError } from '../src/services/errors.ts';
import { describeError, ErrorReports, fingerprintOf, newErrorRef, requestSeverity } from '../src/services/errorReports.ts';
import { ADMIN, ANA, codeOf, mailReady, startApp, type Client, type TestApp } from './helpers.ts';
import { decodedMail, sinkTransport, startSmtpSink, type SmtpSink } from './smtpSink.ts';

/**
 * Error reports: every error is logged; important and critical ones are e-mailed to the
 * administrator (while e-mail works) at most ERROR_MAIL_DAILY_MAX a day (the administration can
 * change it), the same error at most once every ERROR_REPORTS.repeatMs, and the last e-mail of the
 * day says that it is the last one. A browser can report its own failures.
 */

let t: TestApp;
let sink: SmtpSink;
let admin: Client;
let clock = Date.parse('2026-11-13T10:00:00Z');
const logged: string[] = [];

/** Routes that fail on purpose, as a bug in a handler would */
function failingRoutes(app: FastifyInstance): void {
  app.get('/api/test/boom', { config: { public: true } }, async () => {
    throw new Error('the database row was not what the code expected');
  });
  app.get<{ Params: { n: string } }>('/api/test/boom/:n', { config: { public: true } }, async (req) => {
    throw new TypeError(`unexpected value at position ${req.params.n}`);
  });
  app.get('/api/test/other', { config: { public: true } }, async () => {
    throw new RangeError('another bug');
  });
  app.get('/api/test/refused', { config: { public: true } }, async () => {
    throw new AppError(409, 'state-conflict', 'expected refusal');
  });
}

/** The error e-mails in the outbox, oldest first */
async function errorMails(): Promise<Array<{ dedupe_key: string; subject: string; body_text: string; to_key: string }>> {
  const rows = await t.db.kysely.selectFrom('mail_outbox').select(['dedupe_key', 'payload', 'to_key']).where('dedupe_key', 'like', 'alert:error:%').orderBy('id').execute();
  return rows.map((r) => {
    const p = JSON.parse(r.payload) as { subject: string; text: string };
    return { dedupe_key: r.dedupe_key, to_key: r.to_key, subject: p.subject, body_text: p.text };
  });
}

/** Waits until `probe` gives something (the reports of requests are written after the answer) */
async function eventually<T>(probe: () => Promise<T | undefined | null | false> | T | undefined | null | false, ms = 5000): Promise<T> {
  const edge = Date.now() + ms;
  for (;;) {
    const v = await probe();
    if (v) return v;
    if (Date.now() > edge) throw new Error('Timed out waiting for the error report');
    await new Promise((res) => setTimeout(res, 15));
  }
}
const pause = (ms = 120) => new Promise((res) => setTimeout(res, ms));
const ofDay = async (day: string) => (await errorMails()).filter((m) => m.dedupe_key.startsWith(`alert:error:${day}:`));

beforeAll(async () => {
  sink = await startSmtpSink();
  t = await startApp({ ERROR_MAIL_DAILY_MAX: '3' }, (app) => failingRoutes(app), { now: () => clock, transport: sinkTransport(sink) });
  const log = (m: string) => void logged.push(m);
  (t.deps.errorReports as unknown as { log: { info: (m: string) => void; warn: (m: string) => void; error: (m: string) => void } }).log = { info: log, warn: log, error: log };
  admin = await t.login(ADMIN);
  await admin.ok(admin.put('/api/admin/profile', { email: 'boss@example.org', firstNames: 'Marta' }));
  await mailReady(t);
});
afterAll(async () => {
  await t.close();
  await sink.close();
});
beforeEach(() => {
  t.deps.errorReports.forgetRecent();
  logged.length = 0;
});

describe('errors of the requests', () => {
  it('an unexpected failure answers 500 with a reference, is logged in full and e-mailed to the administrator', async () => {
    const r = await t.client().get('/api/test/boom?token=secret-token-123');
    expect(r.statusCode).toBe(500);
    const body = r.json() as { error: { code: string; detail: string } };
    expect(body.error.code).toBe('server-error');
    const ref = /Reference: (\S+)/.exec(body.error.detail)?.[1] ?? '';
    expect(ref).not.toBe('');
    expect(logged.some((l) => l.includes(ref) && l.includes('the database row was not what the code expected') && l.includes('"severity":"important"'))).toBe(true);
    const mail = await eventually(async () => (await errorMails()).find((m) => m.dedupe_key.endsWith(`:${ref}`)));
    expect(mail.to_key).toBe('boss@example.org');
    expect(mail.subject).toContain('Error: Error: the database row was not what the code expected');
    expect(mail.body_text).toContain('GET /api/test/boom (route /api/test/boom) → 500');
    expect(mail.body_text).toContain(ref);
    expect(mail.body_text).toContain('Stack:');
    expect(mail.body_text).toContain('error e-mail 1 of 3');
    // Nothing secret: no query string, no cookie
    expect(mail.body_text).not.toContain('secret-token-123');
    expect(mail.body_text).not.toMatch(/cookie/i);
    // And it really leaves: the mail server receives it
    const got = await eventually(() => sink.inbox.find((m) => decodedMail(m).includes(ref)));
    expect(got.to).toEqual(['<boss@example.org>']);
  });

  it('an expected refusal (an AppError) is neither an error report nor an e-mail', async () => {
    const before = (await errorMails()).length;
    expect(codeOf(await t.client().get('/api/test/refused'))).toBe('state-conflict');
    await pause();
    expect((await errorMails()).length).toBe(before);
    expect(logged.some((l) => l.includes('expected refusal'))).toBe(false);
  });

  it('the same error is e-mailed once; the limit of the day stops the rest and the last one says so', async () => {
    clock = Date.parse('2026-11-14T08:00:00Z');
    await t.deps.errorReports.setLimit(null);
    expect((await t.deps.errorReports.limit()).dailyMax).toBe(3);
    for (const n of [1, 2]) expect((await t.client().get(`/api/test/boom/${n}`)).statusCode).toBe(500);
    // «unexpected value at position N» is the same error whatever N is: e-mailed once
    await eventually(async () => (await ofDay('2026-11-14')).length === 1);
    await pause();
    expect(await ofDay('2026-11-14')).toHaveLength(1);
    expect(logged.filter((l) => l.includes('unexpected value at position'))).toHaveLength(2);
    t.deps.errorReports.forgetRecent();
    // Three more different errors at once: only two fit (3 a day), whatever order they arrive in
    await Promise.all([t.client().get('/api/test/other'), t.client().get('/api/test/boom'), t.client().get('/api/test/boom/3')]);
    await eventually(async () => (await ofDay('2026-11-14')).length === 3);
    await pause();
    const today = await ofDay('2026-11-14');
    expect(today).toHaveLength(3);
    expect(today.at(-1)?.body_text).toContain('THIS IS THE LAST ERROR E-MAIL ALLOWED TODAY');
    expect(today.at(-1)?.body_text).toContain('ERROR_MAIL_DAILY_MAX in .env');
    expect(today[0]?.body_text).not.toContain('THIS IS THE LAST');
    expect((await t.deps.errorReports.limit()).sentToday).toBe(3);
    // Error e-mails have a limit of their own: the daily limit of an address does not stop them
    await eventually(() => sink.inbox.filter((m) => /THIS IS THE LAST ERROR E-MAIL/.test(decodedMail(m))).length === 1);
    // The next day counts again
    clock = Date.parse('2026-11-15T00:00:01Z');
    t.deps.errorReports.forgetRecent();
    await t.client().get('/api/test/other');
    await eventually(async () => (await ofDay('2026-11-15')).length === 1);
  });
});

describe('the limit of error e-mails', () => {
  it('comes from .env and can be changed and restored by the administrator only', async () => {
    const env = await admin.ok<{ dailyMax: number; source: string; envDailyMax: number }>(admin.get('/api/admin/error-reports'));
    expect(env).toMatchObject({ dailyMax: 3, source: 'env', envDailyMax: 3 });
    expect((await admin.ok<{ dailyMax: number; source: string }>(admin.put('/api/admin/error-reports', { dailyMax: 7 }))).source).toBe('admin');
    expect((await admin.ok<{ dailyMax: number }>(admin.get('/api/admin/error-reports'))).dailyMax).toBe(7);
    expect(codeOf(await admin.put('/api/admin/error-reports', { dailyMax: ERROR_REPORTS.dailyMaxMax + 1 }))).toBe('invalid-body');
    expect(codeOf(await admin.put('/api/admin/error-reports', { dailyMax: 'ten' }))).toBe('invalid-body');
    expect((await admin.ok<{ dailyMax: number; source: string }>(admin.put('/api/admin/error-reports', { dailyMax: null }))).source).toBe('env');
    expect((await t.client().get('/api/admin/error-reports')).statusCode).toBe(401);
    const ana = await t.login(ANA);
    expect((await ana.get('/api/admin/error-reports')).statusCode).toBe(403);
    expect((await ana.put('/api/admin/error-reports', { dailyMax: 1 })).statusCode).toBe(403);
  });

  it('the limit of the administration is the one that counts, and its last e-mail says where to change it', async () => {
    clock = Date.parse('2026-11-18T09:00:00Z');
    await t.deps.errorReports.setLimit(1);
    const r = await t.deps.errorReports.report(new Error('only one today'), 'important', { source: 'worker' });
    expect(r).toMatchObject({ mailed: true, reason: 'queued' });
    const [mail] = await ofDay('2026-11-18');
    expect(mail?.body_text).toContain('THIS IS THE LAST ERROR E-MAIL ALLOWED TODAY');
    expect(mail?.body_text).toContain('set in Administration → E-mail');
    expect((await t.deps.errorReports.report(new Error('a second one'), 'important', { source: 'worker' })).reason).toBe('limit');
    await t.deps.errorReports.setLimit(null);
  });

  it('0 turns the e-mails off: errors are still logged', async () => {
    clock = Date.parse('2026-11-16T09:00:00Z');
    await t.deps.errorReports.setLimit(0);
    const r = await t.deps.errorReports.report(new Error('nobody should get this'), 'critical', { source: 'process' });
    expect(r).toMatchObject({ logged: true, mailed: false, reason: 'disabled' });
    expect(logged.some((l) => l.startsWith('CRITICAL Error: nobody should get this'))).toBe(true);
    await t.deps.errorReports.setLimit(null);
    // A minor error is only logged (as a warning)
    expect((await t.deps.errorReports.report('just a note', 'minor', { source: 'worker' })).reason).toBe('minor');
    expect(await ofDay('2026-11-16')).toHaveLength(0);
  });

  it('without a working mail server nothing is queued, but everything is logged', async () => {
    const solo = await startApp({}, undefined, {});
    try {
      solo.deps.outbox.stop();
      const r = await solo.deps.errorReports.report(new Error('no mail here'), 'important', { source: 'worker' });
      expect(r.mailed).toBe(false);
      expect(r.reason).toBe('not-ready');
    } finally {
      await solo.close();
    }
  });
});

describe('errors of the browsers', () => {
  it('a failure of the whole site is important (e-mailed); one of a part of the screen is only logged', async () => {
    clock = Date.parse('2026-11-17T09:00:00Z');
    const c = t.client('10.20.0.1');
    const big = await c.post('/api/client-errors', { name: 'TypeError', message: 'Cannot read properties of undefined', stack: 'at App (main.js:1:2)', scope: 'app', where: 'app', page: '/?x=secret', build: '202611170900', version: '9.9.9' });
    expect(big.statusCode).toBe(202);
    const small = await c.post('/api/client-errors', { name: 'Error', message: 'a chart could not draw', scope: 'area', where: 'area' });
    expect(small.statusCode).toBe(202);
    expect((big.json() as { ref: string }).ref).toMatch(/\S+/);
    const mails = await ofDay('2026-11-17');
    expect(mails).toHaveLength(1);
    expect(logged.some((l) => l.includes('a chart could not draw'))).toBe(true);
    expect(mails[0]?.body_text).toContain('Cannot read properties of undefined');
    expect(mails[0]?.body_text).toContain('BROWSER /');
    expect(mails[0]?.body_text).not.toContain('secret');
    expect(mails[0]?.body_text).toContain('build=202611170900');
  });

  it('a browser cannot flood the server with reports', async () => {
    const c = t.client('10.20.0.2');
    let last = 0;
    for (let i = 0; i <= ERROR_REPORTS.clientPerIpPerHour; i++) last = (await c.post('/api/client-errors', { message: `noise ${i}`, scope: 'area' })).statusCode;
    expect(last).toBe(429);
  });
});

describe('the parts of a report', () => {
  it('describes anything that was thrown, and tells the same error apart from another', () => {
    expect(describeError(new RangeError('x'))).toMatchObject({ name: 'RangeError', message: 'x' });
    expect(describeError('a string')).toMatchObject({ name: 'string', message: 'a string', stack: '' });
    expect(describeError({ a: 1 }).message).toBe('{"a":1}');
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    expect(describeError(circular).message).toBe('[object Object]');
    expect(describeError(new Error('y'.repeat(ERROR_REPORTS.messageMax + 50))).message.length).toBe(ERROR_REPORTS.messageMax + 1);
    expect(fingerprintOf(new Error('row 12 failed'))).toBe(fingerprintOf(new Error('row 99 failed')));
    expect(fingerprintOf(new Error('row 12 failed'))).not.toBe(fingerprintOf(new TypeError('row 12 failed')));
    expect(newErrorRef()).toMatch(/^E[A-Z2-9]{10}$/);
  });

  it('decides the severity of requests and of browser reports', () => {
    expect(requestSeverity(new AppError(503, 'storage-unavailable', 'x'), 503)).toBe('minor');
    expect(requestSeverity(new Error('bug'), 500)).toBe('important');
    expect(requestSeverity(new Error('bad input'), 400)).toBe('minor');
    expect(clientSeverity('app', 'app')).toBe('important');
    expect(clientSeverity('', 'start')).toBe('important');
    expect(clientSeverity('window', 'editor')).toBe('minor');
    expect(clientSeverity('start', '')).toBe('important');
    expect(clientSeverity('fatal', 'react')).toBe('critical');
  });

  it('writes the context of a request and the count of repeats into the e-mail', () => {
    const reports = new ErrorReports(t.cfg, t.db, { adminAlert: async () => ({ queued: false, reason: 'not-ready' as const }) }, { info: () => undefined, warn: () => undefined, error: () => undefined }, { now: () => clock });
    const text = reports.compose(new Error('boom'), 'critical', { source: 'request', request: { method: 'POST', path: '/api/plan/edit', route: '/api/plan/edit', status: 500, id: 'req-1', ip: '10.0.0.1', user: { id: 7, username: 'ana', role: 'user' } } }, 'req-1', { nth: 2, of: 10, last: false, repeats: 4, source: 'env' });
    expect(text).toContain('A critical error happened');
    expect(text).toContain('POST /api/plan/edit (route /api/plan/edit) → 500');
    expect(text).toContain('user ana (user, id 7)');
    expect(text).toContain('4 more time(s)');
    expect(text).toContain('error e-mail 2 of 10');
  });
});
