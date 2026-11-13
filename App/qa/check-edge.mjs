import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const image = process.argv[2];
if (!image) throw new Error('Usage: node qa/check-edge.mjs <built-gateway-image>');
const host = 'edge-qa.example.invalid';
const name = `action-plan-edge-test-${randomUUID()}`;
const temporary = await mkdtemp(join(tmpdir(), 'action-plan-edge-'));
const logs = [];
const children = [];
let gatewayStarted = false;

const listen = (server, port) => new Promise((resolve, reject) => {
  server.once('error', reject).listen(port, '127.0.0.1', () => resolve(server.address().port));
});
const close = (server) => new Promise((resolve) => server.close(resolve));
const portProbe = createServer();
const upstream = createServer(async (req, res) => {
  for await (const _ of req) { /* Drain request data before responding. */ }
  if (req.url === '/api/health' || req.url === '/healthz') return res.end('ready');
  await delay(20_000);
  if (res.destroyed) return;
  if (req.method === 'POST' && req.url === '/api/admin/mail/test') {
    res.setHeader('Content-Type', 'application/json');
    res.end('{"attempt":"qa-delayed-attempt"}');
  } else if (req.url === '/api/attachments/qa-object?inline=1') {
    res.end('qa-delayed-object');
  } else res.end('qa-delayed-default');
});

function start(binary, args) {
  const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  child.on('error', (error) => logs.push(String(error)));
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => {
    logs.push(String(data));
    if (logs.length > 100) logs.shift();
  });
  return child;
}

function call(port, path, body) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, servername: host, headers: { Host: host },
      ca: certificate, method: body ? 'POST' : 'GET' }, async (reply) => {
      try {
        let text = '';
        for await (const bytes of reply) text += bytes;
        resolve({ status: reply.statusCode, body: text });
      } catch (error) { reject(error); }
    });
    req.on('error', reject);
    req.setTimeout(31_000, () => req.destroy(new Error(`Timed out: ${path}`)));
    req.end(body);
  });
}

let certificate;
try {
  // The production gateway image listens on 8080. Use a disposable host and refuse a busy port.
  await listen(portProbe, 8080);
  await close(portProbe);
  const edgePort = await listen(portProbe, 0);
  await close(portProbe);
  const upstreamPort = await listen(upstream, 0);
  const pem = join(temporary, 'server.pem');
  const key = join(temporary, 'server.key');
  const crt = join(temporary, 'server.crt');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', `/CN=${host}`,
    '-addext', `subjectAltName=DNS:${host}`, '-keyout', key, '-out', crt], { stdio: 'ignore' });
  certificate = await readFile(crt);
  await writeFile(pem, Buffer.concat([certificate, await readFile(key)]), { mode: 0o600 });
  const edgeTemplate = await readFile(new URL('../deploy/edge/haproxy.cfg.template', import.meta.url), 'utf8');
  const config = join(temporary, 'haproxy.cfg');
  const rendered = edgeTemplate
    .replace('bind :443', `bind 127.0.0.1:${edgePort}`)
    .replaceAll('@TLS_PEM@', pem)
    .replaceAll('@PLAN_HOST@', host)
    .replaceAll('@API_HOST@', host)
    .replaceAll('@EDGE_ID@', 'qa-edge')
    .replaceAll(/@GATEWAY_[AB]@/g, '127.0.0.1:8080');
  await writeFile(config, rendered);
  execFileSync('haproxy', ['-c', '-f', config], { stdio: 'inherit' });

  start('docker', ['run', '--rm', '--name', name, '--network', 'host',
    '-e', 'GATEWAY_SECRET=qa-disposable-gateway-secret-0123456789',
    '-e', `API_UPSTREAM=127.0.0.1:${upstreamPort}`, '-e', `WEB_UPSTREAM=127.0.0.1:${upstreamPort}`, image]);
  gatewayStarted = true;
  start('haproxy', ['-db', '-f', config]);
  let ready = false;
  for (let attempt = 0; attempt < 30 && !ready; attempt++) {
    ready = (await call(edgePort, '/api/health').catch(() => undefined))?.status === 200;
    if (!ready) await delay(500);
  }
  assert.ok(ready, 'Both proxies must be ready');
  const [smtp, s3, ordinary] = await Promise.all([
    call(edgePort, '/api/admin/mail/test', '{}'),
    call(edgePort, '/api/attachments/qa-object?inline=1'),
    call(edgePort, '/api/qa-short'),
  ]);
  assert.equal(smtp.status, 200);
  assert.deepEqual(JSON.parse(smtp.body), { attempt: 'qa-delayed-attempt' });
  assert.deepEqual(s3, { status: 200, body: 'qa-delayed-object' });
  assert.equal(ordinary.status, 504);
  console.log('Both proxies passed 20-second SMTP/S3 response simulations and the ordinary timeout.');
} catch (error) {
  console.error(logs.join(''));
  throw error;
} finally {
  if (gatewayStarted) {
    try { execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' }); } catch { /* The disposable container may have exited. */ }
  }
  for (const child of children) child.kill('SIGTERM');
  upstream.closeAllConnections();
  await Promise.all([close(upstream), close(portProbe)]);
  await rm(temporary, { recursive: true, force: true });
}
