/// <reference types="node" />
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * The site server (serve/server.mjs, the «app» image) as a real process:
 *  · AP2_COMPARTIR_RUTA: /shr/{token} answers the page when opened directly or reloaded, never indexed,
 *    without Referer; robots.txt keeps crawlers out of /shr/.
 *  · AP2_URL_SERVICIOS: PUBLIC_API_URL (another origin) is written into the page and allowed by the CSP;
 *    a malformed value is ignored (same origin).
 */

const SERVER = fileURLToPath(new URL('../serve/server.mjs', import.meta.url));
const INDEX = '<!doctype html><html lang="en"><head><!--seo--><title>x</title><!--/seo--></head><body><noscript>x</noscript><div id="root"></div></body></html>';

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
      locales: { en_US: { bcp47: 'en-US', language: 'en', name: 'Action Plan', title: 'Action Plan', description: 'd', keywords: 'k', tagline: 't', hostTitle: 'h', hostBody: 'b {host}', calendar: 'c', noscript: 'n' } },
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

describe('site server · AP2_COMPARTIR_RUTA and AP2_URL_SERVICIOS', () => {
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

  it('same origin: the page says no API origin and the CSP connects only to itself', async () => {
    const r = await fetch(`${same.base}/`);
    expect(await r.text()).toContain('<meta name="ap-api-base" content="" />');
    expect(r.headers.get('content-security-policy')).toMatch(/connect-src 'self';/);
  });

  it('separate API origin: written into the page (normalized) and allowed by connect-src and img-src', async () => {
    const r = await fetch(`${split.base}/shr/abcdefghij012345`);
    expect(await r.text()).toContain('<meta name="ap-api-base" content="https://api.example.com" />');
    const csp = r.headers.get('content-security-policy') ?? '';
    expect(csp).toMatch(/connect-src 'self' https:\/\/api\.example\.com;/);
    expect(csp).toMatch(/img-src 'self' data: blob: https:\/\/api\.example\.com;/);
  });

  it('ignores a PUBLIC_API_URL that is not a plain origin (nothing can be injected into the page or the CSP)', async () => {
    const bad = await startSite({ PUBLIC_API_URL: 'https://api.example.com/"><script>alert(1)</script>' });
    try {
      const r = await fetch(`${bad.base}/`);
      const html = await r.text();
      expect(html).toContain('<meta name="ap-api-base" content="" />');
      expect(html).not.toContain('<script>alert(1)');
      expect(r.headers.get('content-security-policy')).toMatch(/connect-src 'self';/);
    } finally {
      await bad.stop();
    }
  });
});
