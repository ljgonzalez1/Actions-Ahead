import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { credentials, ids, yaml } from './fixture.mjs';

const origin = process.env.QA_ORIGIN ?? 'http://127.0.0.1:8080';
const smoke = process.argv.includes('--smoke');
const replica = smoke ? {} : { 'x-qa-replica': '2' };

function call(path, { method = 'GET', body, headers = {} } = {}) {
  return fetch(new URL(path, origin), { method, body, headers, signal: AbortSignal.timeout(90_000) });
}

async function expectStatus(response, expected) {
  const allowed = Array.isArray(expected) ? expected : [expected];
  assert.ok(allowed.includes(response.status), `HTTP ${response.status} from ${response.url}`);
  return response;
}

async function json(response, expected = 200) {
  return (await expectStatus(await response, expected)).json();
}

function jsonCall(method, path, body, headers = {}) {
  return call(path, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });
}

const health = await json(call('/api/health'));
assert.equal(health.ok, true);
assert.equal(health.db, 'up');
assert.equal(health.storage, 'up');
assert.equal((await json(call('/api/health', { headers: replica }))).storage, 'up');

const login = await expectStatus(await jsonCall('POST', '/api/auth/login', credentials), 200);
const cookie = login.headers.getSetCookie()[0]?.split(';', 1)[0];
assert.ok(cookie, 'login issued a cookie');
const loginResult = await login.json();
assert.equal(loginResult.user.role, 'user');
const me = { cookie };
if (!smoke) {
  const authorizedOrigin = 'https://qa-frontend.example.invalid';
  const authorized = await expectStatus(await call('/api/auth/me', { headers: { ...me, origin: authorizedOrigin } }), 200);
  assert.equal(authorized.headers.get('access-control-allow-origin'), authorizedOrigin);
  assert.equal(authorized.headers.get('access-control-allow-credentials'), 'true');
  await authorized.body?.cancel();
  const denied = await expectStatus(await call('/api/auth/me', { headers: { ...me, origin: 'https://denied.example.invalid' } }), 403);
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
  await denied.body?.cancel();
  const adminLogin = await expectStatus(await jsonCall('POST', '/api/auth/login', {
    username: process.env.ADMIN_USERNAME, password: process.env.ADMIN_PASSWORD,
  }), 200);
  const adminCookie = adminLogin.headers.getSetCookie()[0]?.split(';', 1)[0];
  assert.ok(adminCookie);
  await adminLogin.body?.cancel();
  const admin = { cookie: adminCookie };
  const { users } = await json(call('/api/admin/users', { headers: admin }));
  const fixtureUser = users.find((user) => user.uid === loginResult.user.uid);
  assert.ok(fixtureUser);
  await json(jsonCall('PATCH', `/api/admin/users/${fixtureUser.id}`, { apiAccess: true }, admin));
  const { token } = await json(jsonCall('POST', '/api/auth/token', { ...credentials, name: 'QA external', days: 1 }));
  const external = await json(call('/api/auth/me', { headers: { origin: authorizedOrigin, authorization: `Bearer ${token}`, ...replica } }));
  assert.equal(external.user.uid, loginResult.user.uid);
}
assert.equal((await json(call('/api/auth/me', { headers: { ...me, ...replica } }))).user.uid, loginResult.user.uid);
await json(jsonCall('PUT', '/api/me/locale', { locale: 'en_GB' }, me));
await json(jsonCall('PUT', '/api/me/prefs', { setup: 'done', calendarMode: 'month' }, me));

const snapshot = (headers = {}) => json(call('/api/plan', { headers: { ...me, ...headers } }));
const before = await snapshot();
const bad = await json(jsonCall('POST', '/api/plan/upload/preview', { text: yaml.replace('format: 8', 'format: 7') }, me), 422);
assert.ok(bad.error.issues.some((issue) => issue.code === 'format-unsupported'), 'incompatible format diagnosed');
assert.equal((await snapshot()).rev, before.rev);
const preview = await json(jsonCall('POST', '/api/plan/upload/preview', { text: yaml, intent: 'replace' }, me));
await json(jsonCall('POST', '/api/plan/upload/apply', {
  text: yaml, intent: 'replace', token: preview.token, confirmations: ['replace-plan', 'lose-content'],
}, { ...me, ...replica }));
const persisted = await snapshot(replica);
assert.equal(persisted.document.format, 8);
assert.equal(persisted.document.plan.uid, ids.plan);
assert.equal(persisted.document.lines[0].steps[0].uid, ids.api);

const opId = randomUUID();
const check = { version: 0, intent: { type: 'check', nodeId: ids.api } };
const request = (body, headers) => jsonCall('POST', '/api/state/intent', body, { ...me, 'x-op-id': opId, ...headers });
const same = await Promise.all([request(check), request(check, replica)]);
for (const response of same) await json(response, [200, 202]);
let receipt;
for (let attempt = 0; attempt < 50; attempt++) {
  const result = await json(call(`/api/ops/${opId}`, { headers: { ...me, ...replica } }));
  receipt = result.op;
  if (receipt.status === 'done') break;
  await sleep(100);
}
assert.equal(receipt.status, 'done');
assert.equal(receipt.result.records[ids.api].version, 1);
assert.equal((await snapshot(replica)).nodes[ids.api].version, 1, 'both requests persisted one update');
await expectStatus(await request({ ...check, intent: { ...check.intent, nodeId: ids.offline } }, replica), 409);

const fileBody = 'Attachment from the PostgreSQL and S3 fixture. Acción.\n';
const { attachment } = await json(call(`/api/steps/${ids.api}/attachments`, {
  method: 'POST', body: fileBody, headers: { ...me, 'content-type': 'text/plain', 'x-file-name': 'fixture.txt' },
}));
const download = await expectStatus(await call(`/api/attachments/${attachment.uid}`, { headers: { ...me, ...replica } }), 200);
assert.equal(await download.text(), fileBody);
const forbidden = await call(`/api/attachments/${attachment.uid}`);
assert.equal(forbidden.status, 401);
assert.equal((await snapshot()).attachments.some((item) => item.uid === attachment.uid), true);

const requestText = 'Conservar UIDs & text from Part C.\nSecond line.\n' + (smoke ? '' : 'Árvore 🙂 & <C> # literal\n'.repeat(700));
const docx = await expectStatus(await jsonCall('POST', '/api/docs/assistant', {
  mode: 'update', request: requestText,
}, me), 200);
assert.match(docx.headers.get('content-type'), /wordprocessingml\.document/);
const document = new Uint8Array(await docx.arrayBuffer());
assert.deepEqual([...document.subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
if (!smoke) {
  const { strFromU8, unzipSync } = await import('fflate');
  const xml = strFromU8(unzipSync(document)['word/document.xml']);
  assert.match(xml, /Conservar UIDs &amp; text from Part C\./);
  assert.match(xml, /Second line\./);
  assert.equal(xml.match(/Árvore 🙂 &amp; &lt;C&gt; # literal/g)?.length, 700);
  assert.match(xml, /10,001 steps or more/);
  assert.match(xml, /67,108,864 bytes/);
}

const { share } = await json(jsonCall('POST', '/api/shares', { tabs: ['*'], label: 'QA link' }, me));
const shared = await json(call(`/api/share/${share.token}`, { headers: replica }));
assert.equal(shared.share.label, 'QA link');
const page = await expectStatus(await call(`/shr/${share.token}`), 200);
assert.match(page.headers.get('content-type'), /text\/html/);
const entry = await page.text();
assert.match(entry, /<script[^>]+src="\/assets\//);
await expectStatus(await call(`/api/shares/${share.id}`, { method: 'DELETE', headers: { ...me, ...replica } }), 204);
await expectStatus(await call(`/api/share/${share.token}`), 410);
assert.ok((await json(call('/api/shares', { headers: me }))).shares.some((item) => item.id === share.id && item.revokedAt));

if (smoke) {
  // Overlap requests to both upstreams, below the configured per-IP connection and burst caps.
  const requests = Array.from({ length: 48 }, (_, index) => {
    const api = index % 2 === 0;
    return call(api ? '/api/ping' : '/version.json').then(async (response) => {
      await expectStatus(response, api ? 204 : 200);
      await response.body?.cancel();
    });
  });
  await Promise.all(requests);
}

console.log(smoke ? 'Final images passed HTTP, upload, DOCX and share smoke checks.' : 'PostgreSQL and S3 integration passed on both API replicas.');
