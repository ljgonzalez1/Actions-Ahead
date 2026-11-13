import assert from 'node:assert/strict';
import { request } from 'node:http';
import { credentials, yaml } from './fixture.mjs';

const origin = process.env.QA_ORIGIN ?? 'http://127.0.0.1:8080';
const gateway = process.argv.includes('--gateway');
const yamlLimit = 67_108_864;
const gatewayLimit = 134_217_728;

function post(path, body, cookie) {
  return fetch(new URL(path, origin), {
    method: 'POST', body, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    signal: AbortSignal.timeout(90_000),
  });
}

const login = await post('/api/auth/login', JSON.stringify(credentials));
assert.equal(login.status, 200);
const cookie = login.headers.getSetCookie()[0]?.split(';', 1)[0];
assert.ok(cookie);
await login.body?.cancel();
const plan = async () => {
  const response = await fetch(new URL('/api/plan', origin), { headers: { cookie }, signal: AbortSignal.timeout(15_000) });
  assert.equal(response.status, 200);
  return response.json();
};
const before = await plan();
const upload = (body) => post('/api/plan/upload/preview', body, cookie);

function yamlRequest(bytes, requestBytes) {
  const file = Buffer.alloc(bytes, 'a');
  file.write(`${yaml}# UTF-8 boundary fixture: café`);
  file[bytes - 1] = 10;
  const payload = JSON.stringify({ fileName: 'size.yaml', base64: file.toString('base64'), intent: 'replace' });
  if (requestBytes === undefined) return payload;
  const body = Buffer.alloc(requestBytes, ' ');
  assert.ok(Buffer.byteLength(payload) < requestBytes);
  body.write(payload);
  return body;
}

const accepted = await upload(yamlRequest(yamlLimit, gateway ? gatewayLimit : undefined));
assert.equal(accepted.status, 200, `a ${yamlLimit}-byte YAML must be previewed`);
const preview = await accepted.json();
assert.ok(preview.token);
assert.equal(preview.bytes, yamlLimit);
const tooMuchYaml = await upload(yamlRequest(yamlLimit + 1));
assert.equal(tooMuchYaml.status, 413);
assert.equal((await tooMuchYaml.json()).error.code, 'upload-too-large');
if (gateway) {
  const tooMuchBody = await new Promise((resolve, reject) => {
    const oversized = request(new URL('/api/plan/upload/preview', origin), {
      method: 'POST', headers: { cookie, 'content-type': 'application/json', 'content-length': gatewayLimit + 1, expect: '100-continue' },
      signal: AbortSignal.timeout(15_000),
    }, (response) => { response.resume(); resolve(response); });
    oversized.once('error', reject);
    oversized.once('continue', () => oversized.destroy(new Error('Nginx accepted an oversized HTTP body')));
    oversized.flushHeaders();
  });
  assert.equal(tooMuchBody.statusCode, 413);
  assert.match(tooMuchBody.headers['content-type'], /^text\/html/);
}
const after = await plan();
assert.equal(after.rev, before.rev);
assert.equal(after.hash, before.hash);
console.log(`YAML byte boundary passed${gateway ? ' through the exact Nginx HTTP body limit' : ''}.`);
