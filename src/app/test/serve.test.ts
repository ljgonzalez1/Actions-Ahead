/// <reference types="node" />
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, get as httpGet } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_VERSION } from '@plan/config';

/**
 * The site server (serve/server.mjs, the «app» image) as a real process:
 *  · REQ_SHARE_PATH: /shr/{token} answers the page when opened directly or reloaded, never indexed,
 *    without Referer; robots.txt keeps crawlers out of /shr/.
 *  · REQ_URL_SERVICES, REQ_API_CHAIN: the addresses of PUBLIC_API_URL and API_BASE_PATH are written
 *    into the page and allowed by the CSP; malformed values are ignored (same origin, /api/).
 *  · REQ_NETWORK_PANEL: with API_INTERNAL_URL the server asks the API for its identity, its addresses and the
 *    hosts it allows now.
 */

const SERVER = fileURLToPath(new URL('../serve/server.mjs', import.meta.url));
const INDEX = '<!doctype html><html lang="en"><head><!--seo--><title>x</title><!--/seo--></head><body><noscript>x</noscript><div id="root"></div></body></html>';

/** A GET with another Host header (fetch does not let a page, nor Node's fetch, choose it) */
function getWithHost(url: string, host: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    httpGet(url, { headers: { host } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    }).on('error', reject);
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      const port = typeof a === 'object' && a ? a.port : 0;
      s.close(() => resolve(port));
    });
  });
}

interface Site {
  base: string;
  stop: () => Promise<void>;
}

async function startSite(env: Record<string, string>): Promise<Site> {
  const dist = mkdtempSync(join(tmpdir(), 'ap-site-'));
  writeFileSync(join(dist, 'index.html'), INDEX);
  writeFileSync(
    join(dist, 'seo.json'),
    JSON.stringify({
      fallback: 'en_US',
      locales: {
        en_US: { bcp47: 'en-US', language: 'en', name: 'Action Plan', title: 'Action Plan', description: 'd', keywords: 'k', tagline: 't', hostTitle: 'h', hostBody: 'b {host}', calendar: 'c', noscript: 'n' },
        es_CL: { bcp47: 'es-CL', language: 'es', name: 'Action plan', title: 'Action plan', description: 'd-es', keywords: 'k', tagline: 't-es', hostTitle: 'h', hostBody: 'b {host}', calendar: 'c', noscript: 'n' },
      },
    }),
  );
  const port = await freePort();
  const child: ChildProcess = spawn(process.execPath, [SERVER, dist], { env: { PATH: process.env['PATH'] ?? '', PORT: String(port), ALLOWED_HOSTS: '127.0.0.1,localhost', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the site server did not start')), 10_000);
    child.stdout?.on('data', (d: Buffer) => {
      if (String(d).includes('Site on')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once('exit', (code) => reject(new Error(`the site server stopped (${code})`)));
  });
  return {
    base: `http://127.0.0.1:${port}`,
    stop: async () => {
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
      rmSync(dist, { recursive: true, force: true });
    },
  };
}

describe('site server · REQ_SHARE_PATH and REQ_URL_SERVICES', () => {
  let same: Site;
  let split: Site;
  beforeAll(async () => {
    same = await startSite({ PUBLIC_APP_URL: 'https://plan.example.com' });
    split = await startSite({ PUBLIC_APP_URL: 'https://plan.example.com', PUBLIC_API_URL: 'https://API.example.com/' });
  });
  afterAll(async () => {
    await same?.stop();
    await split?.stop();
  });

  it('serves the page for /shr/{token}, opened directly or reloaded, never indexed and without Referer', async () => {
    for (const path of ['/shr/abcdefghij012345', '/shr/abcdefghij012345/', '/shr/not-a-token']) {
      const r = await fetch(`${same.base}${path}`);
      expect(r.status).toBe(200);
      expect(r.headers.get('content-type')).toMatch(/text\/html/);
      expect(r.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      expect(r.headers.get('referrer-policy')).toBe('no-referrer');
      expect(r.headers.get('cache-control')).toBe('no-cache');
      expect(await r.text()).toContain('<div id="root">');
    }
    // The rest of the app keeps its own policy
    const home = await fetch(`${same.base}/`);
    expect(home.headers.get('x-robots-tag')).toBeNull();
    expect(home.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
  });

  it('keeps crawlers out of /shr/ and never serves the API', async () => {
    const robots = await (await fetch(`${same.base}/robots.txt`)).text();
    expect(robots).toMatch(/Disallow: \/shr\//);
    expect((await fetch(`${same.base}/api/share/abcdefghij012345`)).status).toBe(404);
  });

  it('same origin: the page lists «self», the path /api/ and the CSP connects only to itself', async () => {
    const r = await fetch(`${same.base}/`);
    const html = await r.text();
    expect(html).toContain('<meta name="ap-api-addresses" content="self" />');
    expect(html).toContain('<meta name="ap-api-path" content="/api/" />');
    expect(html).toContain('<meta name="ap-api-instance" content="" />');
    expect(r.headers.get('content-security-policy')).toMatch(/connect-src 'self';/);
  });

  it('REQ_API_CHAIN: several addresses, in order and normalized, allowed by connect-src and img-src; API_BASE_PATH in the page', async () => {
    const r = await fetch(`${split.base}/shr/abcdefghij012345`);
    const html = await r.text();
    expect(html).toContain('<meta name="ap-api-addresses" content="https://api.example.com" />');
    const csp = r.headers.get('content-security-policy') ?? '';
    expect(csp).toMatch(/connect-src 'self' https:\/\/api\.example\.com;/);
    expect(csp).toMatch(/img-src 'self' data: blob: https:\/\/api\.example\.com;/);
    const chain = await startSite({ PUBLIC_API_URL: 'self, http://15.0.2.23:83 https://B.example2.com/', API_BASE_PATH: '/api/beta/v1' });
    try {
      const c = await fetch(`${chain.base}/`);
      const page = await c.text();
      expect(page).toContain('<meta name="ap-api-addresses" content="self http://15.0.2.23:83 https://b.example2.com" />');
      expect(page).toContain('<meta name="ap-api-path" content="/api/beta/v1/" />');
      expect(c.headers.get('content-security-policy')).toMatch(/connect-src 'self' http:\/\/15\.0\.2\.23:83 https:\/\/b\.example2\.com;/);
    } finally {
      await chain.stop();
    }
  });

  it('REQ_LANDING_LANGUAGE: the name and the description of the site follow the language of the visitor', async () => {
    const site = await startSite({ SITE_NAME: 'Action plan', SITE_DESCRIPTION: 'Structure your tasks', SITE_NAME_EN: 'Action plan', SITE_DESCRIPTION_EN: 'Structure your tasks' });
    try {
      const en = await (await fetch(`${site.base}/`, { headers: { 'accept-language': 'en-GB,en;q=0.9' } })).text();
      expect(en).toContain('<title>Action plan — t</title>');
      expect(en).toContain('<meta name="description" content="Structure your tasks" />');
      expect(en).toContain('<html lang="en-US"');
      const es = await (await fetch(`${site.base}/`, { headers: { 'accept-language': 'es-CL,es;q=0.9' } })).text();
      expect(es).toContain('<title>Action plan — t-es</title>');
      expect(es).toContain('<meta name="description" content="Structure your tasks" />');
      // The language chosen on the page (its cookie) wins over the browser's
      const chosen = await (await fetch(`${site.base}/`, { headers: { 'accept-language': 'es-CL', cookie: 'ap_locale=en_US' } })).text();
      expect(chosen).toContain('<title>Action plan — t</title>');
      const manifest = (await (await fetch(`${site.base}/manifest.webmanifest`, { headers: { 'accept-language': 'en' } })).json()) as { name: string; description: string };
      expect(manifest).toMatchObject({ name: 'Action plan', description: 'Structure your tasks' });
    } finally {
      await site.stop();
    }
  });

  it('ignores addresses and paths that are not plain (nothing can be injected into the page or the CSP)', async () => {
    const bad = await startSite({ PUBLIC_API_URL: 'https://api.example.com/"><script>alert(1)</script>', API_BASE_PATH: '/x/"><b>' });
    try {
      const r = await fetch(`${bad.base}/`);
      const html = await r.text();
      expect(html).toContain('<meta name="ap-api-addresses" content="self" />');
      expect(html).toContain('<meta name="ap-api-path" content="/api/" />');
      expect(html).not.toContain('<script>alert(1)');
      expect(html).not.toContain('<b>');
      expect(r.headers.get('content-security-policy')).toMatch(/connect-src 'self';/);
    } finally {
      await bad.stop();
    }
  });

  it('REQ_NETWORK_PANEL: asks the API (through API_INTERNAL_URL) for its identity, its addresses and the hosts it allows now', async () => {
    const seen: string[] = [];
    const api = createHttpServer((req, res) => {
      const host = String(req.headers.host ?? '');
      seen.push(`${req.url} ${host}`);
      if (!['127.0.0.1', 'localhost', 'extra.example.com'].includes(host.replace(/:\d+$/, ''))) {
        res.writeHead(421, { 'content-type': 'application/json' }).end('{"error":{"code":"host-not-allowed","message":"no"}}');
        return;
      }
      if (req.url === '/api/v2/ping') res.writeHead(204).end();
      else if (req.url === '/api/v2/instance') res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ instance: 'Inst_0123456789abcdefgh', version: APP_VERSION, path: '/api/v2/', addresses: ['https://api.example.com', 'self'] }));
      else res.writeHead(404).end();
    });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', () => r()));
    const a = api.address();
    const apiPort = typeof a === 'object' && a ? a.port : 0;
    const site = await startSite({ API_INTERNAL_URL: `http://127.0.0.1:${apiPort}`, API_BASE_PATH: '/api/v2/', ALLOWED_HOSTS: '127.0.0.1' });
    try {
      // A host .env does not list, allowed by the API now (the administration added it)
      expect((await getWithHost(`${site.base}/`, 'extra.example.com')).status).toBe(200);
      // A host the API refuses, and one .env allows while the API says no
      expect((await getWithHost(`${site.base}/`, 'evil.example.org')).status).toBe(421);
      // The identity and the addresses in force reach the page and the CSP
      let page = '';
      for (let i = 0; i < 40 && !page.includes('Inst_0123456789abcdefgh'); i++) {
        await new Promise((r) => setTimeout(r, 50));
        page = await (await fetch(`${site.base}/`)).text();
      }
      expect(page).toContain('<meta name="ap-api-instance" content="Inst_0123456789abcdefgh" />');
      expect(page).toContain('<meta name="ap-api-addresses" content="https://api.example.com self" />');
      expect(seen.some((x) => x.startsWith('/api/v2/ping extra.example.com'))).toBe(true);
    } finally {
      await site.stop();
      await new Promise((r) => api.close(r));
    }
  });
});
