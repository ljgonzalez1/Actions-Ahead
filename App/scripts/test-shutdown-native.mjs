import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Agent, createServer, get } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';

const app = resolve(import.meta.dirname, '..');
const deadline = (ms, description) => new Promise((_, reject) => {
  const timer = setTimeout(() => reject(new Error(`${description}: exceeded ${ms}ms`)), ms);
  timer.unref();
});

async function freePort() {
  const server = createServer((_req, res) => res.end());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((e) => e ? reject(e) : resolve()));
  return port;
}

async function startWeb() {
  const root = mkdtempSync(join(tmpdir(), 'ap-site-stop-'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><html lang="en"><head><!--seo--><!--/seo--></head><body>OK</body></html>');
  writeFileSync(join(root, 'seo.json'), JSON.stringify({ fallback: 'en_CA', locales: {
    en_CA: { bcp47: 'en-CA', language: 'en', name: 'Test', title: 'Test', description: 'QA', tagline: 'QA', keywords: 'test', noscript: 'JS' },
  } }));
  writeFileSync(join(root, 'manifest.webmanifest'), '{}');
  const port = await freePort();
  const child = spawn(process.execPath, ['web/serve/server.mjs', root], {
    cwd: app, env: { ...process.env, PORT: String(port), ALLOWED_HOSTS: '127.0.0.1', WEB_SHUTDOWN_GRACE_MS: '3000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (buf) => { log += buf.toString(); });
  child.stderr.on('data', (buf) => { log += buf.toString(); });
  const url = `http://127.0.0.1:${port}/healthz`;
  try {
    await Promise.race([new Promise((resolve, reject) => {
      let count = 0;
      const tryHealth = () => {
        get(url, (res) => { res.resume(); res.on('end', () => res.statusCode === 200 ? resolve() : reject(new Error(`health=${res.statusCode}`))); })
          .on('error', (err) => {
            if (child.exitCode !== null || ++count > 100) reject(err);
            else setTimeout(tryHealth, 30);
          });
      };
      tryHealth();
    }), deadline(5000, 'web server readiness')]);
  } catch (err) {
    child.kill('SIGKILL');
    rmSync(root, { force: true, recursive: true });
    throw new Error(`Could not start web: ${err} / ${log}`);
  }
  return { child, root, url, log: () => log };
}

for (const signal of ['SIGTERM', 'SIGINT']) {
  test(`web drains HTTP and exits zero when Docker sends ${signal}`, { timeout: 10000 }, async () => {
    const { child, root, log } = await startWeb();
    try {
      child.kill(signal);
      const [code, received] = await Promise.race([once(child, 'exit'), deadline(5000, signal)]);
      assert.equal(code, 0, `Expected graceful exit, got code=${code}, signal=${received}\n${log()}`);
      assert.equal(received, null);
      assert.match(log(), /HTTP server closed cleanly/);
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
      rmSync(root, { force: true, recursive: true });
    }
  });
}

test('a keep-alive browser connection does not cause a web SIGKILL (137)', { timeout: 10000 }, async () => {
  const { child, root, url, log } = await startWeb();
  const agent = new Agent({ keepAlive: true });
  try {
    await new Promise((resolve, reject) => {
      get(url, { agent }, (res) => {
        res.resume();
        res.on('end', () => res.statusCode === 200 ? resolve() : reject(new Error(`health=${res.statusCode}`)));
      }).on('error', reject);
    });
    child.kill('SIGTERM');
    const [code, received] = await Promise.race([once(child, 'exit'), deadline(5000, 'keep-alive shutdown')]);
    assert.equal(code, 0, log());
    assert.equal(received, null);
  } finally {
    agent.destroy();
    if (child.exitCode === null) child.kill('SIGKILL');
    rmSync(root, { force: true, recursive: true });
  }
});

test('production Compose gives web and API enough graceful shutdown time', () => {
  const compose = readFileSync(join(app, 'compose.yml'), 'utf8');
  assert.match(compose, /x-api:.*?stop_grace_period: 70s/s);
  assert.match(compose, /\n  web:.*?stop_grace_period: 70s/s);
  assert.match(compose, /\n  backup:.*?stop_grace_period: 60s/s);
  assert.match(compose, /WEB_SHUTDOWN_GRACE_MS/);
  for (const sample of ['example.env', 'template.env']) {
    const envText = readFileSync(join(app, sample), 'utf8');
    assert.match(envText, /^WEB_SHUTDOWN_GRACE_MS=45000$/m,
      `${sample} must document the actual web shutdown default`);
  }
  const api = readFileSync(join(app, 'api/src/cli/commands.ts'), 'utf8');
  assert.match(api, /process\.on\('SIGTERM'/);
  assert.match(api, /app\.close\(\)/);
  assert.match(api, /db\.close\(\)/);
  const script = readFileSync(join(app, 'backup/worker.sh'), 'utf8');
  assert.match(script, /trap 'gracious_stop' TERM INT/);
  assert.doesNotMatch(script, /trap - EXIT INT TERM/);
});
