import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The gateway (src/gateway/default.conf.template) in front of the routes of the API.
 *
 * nginx answers by itself a prefix location that ends in «/» when its address comes without that «/»
 * (/api/admin/mail under «location ^~ /api/admin/mail/»): a 301 to the address with it. Behind a proxy
 * that redirect pointed at the gateway's own scheme and port (http://<host>:8080/api/admin/mail/),
 * which a page on https cannot follow, and the API has no route there anyway: the mail settings of
 * the administration could neither be read nor saved (v0.8.3).
 */

const SRC = fileURLToPath(new URL('../../', import.meta.url));
const TEMPLATE = join(SRC, 'gateway/default.conf.template');
const API_SOURCES = join(SRC, 'backend/src');
// The image of the API copies the gateway into its test stage; elsewhere it may be missing
const HAS_FILES = existsSync(TEMPLATE) && existsSync(API_SOURCES);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith('.ts')) out.push(full);
  }
  return out;
}

/** Every route of the API as Fastify declares it: app.get('/api/…'), app.post<{ … }>('/api/…', …) */
function apiRoutes(): Set<string> {
  const out = new Set<string>();
  for (const f of walk(API_SOURCES))
    for (const m of readFileSync(f, 'utf8').matchAll(/\bapp\.(?:get|head|post|put|patch|delete)\b[^(\n]*\(\s*'(\/api\/[^']*)'/g)) out.add(m[1]!);
  return out;
}

interface Locations {
  /** «location = /path» */
  exact: Set<string>;
  /** «location /path» and «location ^~ /path» */
  prefix: string[];
  /** «location ~ regex» with the text of its block */
  regex: { pattern: string; body: string }[];
}

/** The text of the block whose «{» is at «open» (the «${…}» of the template are not braces of nginx) */
function block(conf: string, open: number): string {
  let depth = 0;
  for (let i = open; i < conf.length; i++) {
    if (conf[i] === '$' && conf[i + 1] === '{') {
      const end = conf.indexOf('}', i);
      if (end < 0) break;
      i = end;
    } else if (conf[i] === '{') depth++;
    else if (conf[i] === '}' && --depth === 0) return conf.slice(open + 1, i);
  }
  return conf.slice(open + 1);
}

function locations(conf: string): Locations {
  const exact = new Set<string>();
  const prefix: string[] = [];
  const regex: { pattern: string; body: string }[] = [];
  for (const m of conf.matchAll(/^[ \t]*location[ \t]+(=|\^~|~\*?)?[ \t]*(\S+)[ \t]*\{/gm)) {
    const [, modifier, path] = m;
    if (modifier === '=') exact.add(path!);
    else if (modifier?.startsWith('~')) regex.push({ pattern: path!, body: block(conf, m.index! + m[0].length - 1) });
    else if (path!.startsWith('/')) prefix.push(path!);
  }
  return { exact, prefix, regex };
}

describe.skipIf(!HAS_FILES)('the gateway in front of the routes of the API', () => {
  const conf = HAS_FILES ? readFileSync(TEMPLATE, 'utf8') : '';
  const routes = HAS_FILES ? apiRoutes() : new Set<string>();
  const loc = locations(conf);

  it('reads the routes and the locations it checks', () => {
    expect(routes.has('/api/admin/mail')).toBe(true);
    expect(routes.has('/api/auth/me')).toBe(true);
    expect(loc.prefix).toContain('/api/');
    expect(loc.exact.has('/api/plan/yaml')).toBe(true);
  });

  it('no route of the API is the address of a prefix location without its final «/» (nginx would answer it with a 301)', () => {
    const redirected = loc.prefix.filter((p) => p.length > 1 && p.endsWith('/') && routes.has(p.slice(0, -1)) && !loc.exact.has(p.slice(0, -1)));
    expect(redirected).toEqual([]);
  });

  it('every mail route of the administration gets GATEWAY_MAIL_TIMEOUT, reading and saving the settings included', () => {
    const mail = loc.regex.filter((r) => r.body.includes('${GATEWAY_MAIL_TIMEOUT}'));
    expect(mail).toHaveLength(1);
    const re = new RegExp(mail[0]!.pattern);
    const paths = [...routes].filter((r) => r === '/api/admin/mail' || r.startsWith('/api/admin/mail/')).map((r) => r.replace(/:[A-Za-z]+/g, '7'));
    expect(paths).toEqual(expect.arrayContaining(['/api/admin/mail', '/api/admin/mail/test', '/api/admin/mail/outbox/7/retry']));
    for (const p of paths) expect(re.test(p), p).toBe(true);
    expect(re.test('/api/admin/mailbox')).toBe(false);
    expect(re.test('/api/admin/users')).toBe(false);
  });

  it('a redirect nginx makes by itself keeps the scheme, host and port the browser used (never http://<host>:8080)', () => {
    expect(conf).toMatch(/^[ \t]*absolute_redirect off;/m);
  });
});
