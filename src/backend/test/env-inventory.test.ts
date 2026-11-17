import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SECRET_FILE_VARIABLES } from '../src/config/env.ts';
import { FORMAT_VERSION } from '@plan/config';

/**
 * REQ_ENV_GUIDE, REQ_ENV_EXAMPLE and the owner's item «Complete and document
 * the environment template»: every environment variable really read and its deployment services is
 * documented in example.env, and example.env documents nothing that nobody reads. .env (the file of
 * an installation, when there is one) sets only settings example.env documents.
 *
 * What counts as «read» (scanned from the files below):
 *  · code (TS/JS of backend, app, shared): process.env.X, process.env['X'], env['X'],
 *    import.meta.env.X, and in backend/src/config and backend/src/backup/config.ts the names passed
 *    as string literals to the helpers; dynamic names (template literals) are declared in DYNAMIC_READS;
 *  · compose.yml and stack.yml: every ${X…} interpolation (read from .env by Docker Compose);
 *  · the gateway's template: every ${X} (rendered from the container's environment);
 *  · shell entrypoints: every $X / ${X} not assigned in the same script;
 *  · Dockerfiles: ARG and ENV names.
 * What counts as «documented» in example.env: a line «X=…» or «# X=…» (a setting), or
 * «## internal: X» (set by compose.yml, stack.yml, an image or a tool). Lines starting with «##»
 * are documentation: «## X=…» is an example, never a setting.
 *
 * TO EXTEND (other areas): read a new variable with a literal name (env['BACKUP_X']) and add it to
 * example.env with its comment; the test then passes. A name built at run time must be added to
 * DYNAMIC_READS below. Removing a read means removing its lines from example.env and .env.
 */

const SRC = fileURLToPath(new URL('../../', import.meta.url));
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const TEMPLATE = join(ROOT, 'example.env');
const DOTENV = join(ROOT, '.env');
const HAS_ROOT = existsSync(TEMPLATE) && existsSync(join(ROOT, 'compose.yml'));

/** Folders and files of the product (tests, maintainer scripts and dependencies are not configuration) */
const CODE_DIRS = ['backend/src', 'app/src', 'app/serve', 'app/vite', 'shared/config/src', 'shared/i18n/src', 'shared/core/src'];
const CODE_FILES = ['backend/build.mjs', 'app/vite.config.ts'];
const SHELL_FILES = ['backend/docker-entrypoint.sh', 's3/docker-entrypoint.sh', 'gateway/12-gateway-key.envsh'];
const DOCKERFILES = ['backend/Dockerfile', 'app/Dockerfile', 'gateway/Dockerfile', 's3/Dockerfile'];
const GATEWAY_TEMPLATES = ['gateway/default.conf.template'];
const COMPOSE_FILES = ['compose.yml', 'stack.yml'];

/** Names read through template literals in backend/src/config/env.ts (kept in sync by a check below) */
const DYNAMIC_READS = [
  // credentials(env, 'ADMIN' | 'INITIAL_USER', …): `${prefix}_USERNAME`, `${prefix}_PASSWORD`
  'ADMIN_USERNAME',
  'ADMIN_PASSWORD',
  'INITIAL_USER_USERNAME',
  'INITIAL_USER_PASSWORD',
  // the profile of the first user: `INITIAL_USER_${k}`
  'INITIAL_USER_FIRST_NAMES',
  'INITIAL_USER_LAST_NAMES',
  'INITIAL_USER_BIRTH_DATE',
  'INITIAL_USER_PHONE',
  'INITIAL_USER_EMAIL',
  // withFileSecrets: `${name}_FILE` (and `name`, checked against it)
  ...SECRET_FILE_VARIABLES,
  ...SECRET_FILE_VARIABLES.map((n) => `${n}_FILE`),
];
/** Template literals of env.ts that build a variable name (each one is covered by DYNAMIC_READS) */
const DYNAMIC_SITES = 4;

/** Read by tools, not by a file of the repository */
const TOOL_VARIABLES = ['COMPOSE_PROFILES'];
/** Not configuration: the system, Vite's own constants, parts of dynamic names (INITIAL_USER_ + FIRST_NAMES…) */
// BACKUP_DB_CLIENT: only the name used in the messages of a retired engine (the backup database has no engine setting)
const NOT_CONFIGURATION = new Set(['PATH', 'HOME', 'PWD', 'TMPDIR', 'CI', 'BASE_URL', 'DEV', 'PROD', 'MODE', 'SSR', 'INITIAL_USER', 'FIRST_NAMES', 'LAST_NAMES', 'BIRTH_DATE', 'BACKUP_DB_CLIENT']);

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === 'coverage') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mjs|js)$/.test(name) && !name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

const text = (p: string): string => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const NAME = '[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*';

type Reads = Map<string, Set<string>>;
function add(reads: Reads, name: string, where: string): void {
  if (NOT_CONFIGURATION.has(name)) return;
  if (!reads.has(name)) reads.set(name, new Set());
  reads.get(name)?.add(where);
}

/** Every variable read, with the files that read it */
function scanReads(): Reads {
  const reads: Reads = new Map();
  const code = [...CODE_DIRS.flatMap((d) => walk(join(SRC, d))), ...CODE_FILES.map((f) => join(SRC, f)).filter(existsSync)];
  for (const file of code) {
    const t = text(file);
    const where = relative(SRC, file);
    for (const re of [new RegExp(`process\\.env\\.(${NAME})`, 'g'), new RegExp(`process\\.env\\[['"](${NAME})['"]\\]`, 'g'), new RegExp(`\\benv\\[['"](${NAME})['"]\\]`, 'g'), new RegExp(`import\\.meta\\.env\\.(${NAME})`, 'g')]) {
      for (const m of t.matchAll(re)) add(reads, m[1] as string, where);
    }
    // The helpers of env.ts take the names as literals: get('S3_ENDPOINT'), read('PUBLIC_APP_URL', …)
    if (where.startsWith('backend/src/config/') || where === 'backend/src/backup/config.ts') for (const m of t.matchAll(/'([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)'/g)) add(reads, m[1] as string, where);
  }
  for (const n of DYNAMIC_READS) add(reads, n, 'backend/src/config/env.ts (dynamic)');
  for (const f of SHELL_FILES) {
    const t = text(join(SRC, f));
    const assigned = new Set([...t.matchAll(new RegExp(`^\\s*(?:export\\s+)?(${NAME})=`, 'gm')), ...t.matchAll(new RegExp(`\\bfor (${NAME}) in`, 'g'))].map((m) => m[1] as string));
    for (const m of t.matchAll(new RegExp(`\\$\\{?(${NAME})`, 'g'))) if (!assigned.has(m[1] as string)) add(reads, m[1] as string, f);
    // Names checked through «eval value=\${$name}» loops: for name in A B C
    for (const m of t.matchAll(/for name in ([A-Z0-9_ ]+);/g)) for (const n of (m[1] ?? '').trim().split(/\s+/)) add(reads, n, f);
  }
  for (const f of DOCKERFILES) {
    const t = text(join(SRC, f));
    for (const m of t.matchAll(new RegExp(`^ARG (${NAME})`, 'gm'))) add(reads, m[1] as string, f);
    for (const block of t.matchAll(/^ENV ((?:[^\n]*\\\n)*[^\n]*)/gm)) for (const m of (block[1] ?? '').matchAll(new RegExp(`(?:^|\\s)(${NAME})=`, 'g'))) add(reads, m[1] as string, f);
  }
  for (const f of GATEWAY_TEMPLATES) for (const m of text(join(SRC, f)).matchAll(new RegExp(`\\$\\{(${NAME})\\}`, 'g'))) add(reads, m[1] as string, f);
  for (const f of COMPOSE_FILES) {
    const t = text(join(ROOT, f));
    for (const m of t.matchAll(new RegExp(`(?<!\\$)\\$\\{(${NAME})(?::?[-?][^}]*)?\\}`, 'g'))) add(reads, m[1] as string, f);
    // environment: keys set for the containers (internal names such as ROOT_ACCESS_KEY)
    for (const m of t.matchAll(new RegExp(`^\\s{6}(${NAME}):`, 'gm'))) add(reads, m[1] as string, `${f} (environment)`);
  }
  for (const n of TOOL_VARIABLES) add(reads, n, 'Docker Compose');
  return reads;
}

interface Documented {
  settings: Set<string>;
  active: Set<string>;
  internal: Set<string>;
}
function parseTemplate(t: string): Documented {
  const settings = new Set<string>();
  const active = new Set<string>();
  const internal = new Set<string>();
  for (const line of t.split('\n')) {
    let m = new RegExp(`^(${NAME})=`).exec(line);
    if (m) {
      settings.add(m[1] as string);
      active.add(m[1] as string);
      continue;
    }
    m = new RegExp(`^#\\s?(${NAME})=`).exec(line);
    if (m) {
      settings.add(m[1] as string);
      continue;
    }
    m = new RegExp(`^#+\\s+internal:\\s+(${NAME})\\b`).exec(line);
    if (m) internal.add(m[1] as string);
  }
  return { settings, active, internal };
}

describe('env inventory (REQ_ENV_GUIDE, REQ_ENV_EXAMPLE)', () => {
  it('declares every dynamic read of env.ts', () => {
    const env = text(join(SRC, 'backend/src/config/env.ts'));
    const sites = [...env.matchAll(/env\[`[^`]*\$\{[^`]*`\]/g)].length;
    expect(sites, 'a new env[`…${…}…`] read in env.ts needs its names in DYNAMIC_READS (and DYNAMIC_SITES updated)').toBe(DYNAMIC_SITES);
  });

  it.skipIf(!HAS_ROOT)(`example.env documents every variable read by ${FORMAT_VERSION} and its deployment services`, () => {
    const reads = scanReads();
    const doc = parseTemplate(text(TEMPLATE));
    const missing = [...reads.keys()].filter((n) => !doc.settings.has(n) && !doc.internal.has(n)).map((n) => `${n} (read by ${[...(reads.get(n) ?? [])].join(', ')})`);
    expect(missing, 'variables read but not documented in example.env').toEqual([]);
  });

  it.skipIf(!HAS_ROOT)('example.env documents nothing that nobody reads', () => {
    const reads = scanReads();
    const doc = parseTemplate(text(TEMPLATE));
    const unknown = [...doc.settings, ...doc.internal].filter((n) => !reads.has(n));
    expect(unknown, 'documented in example.env but read by nothing (remove them, or the reading code is missing)').toEqual([]);
  });

  it.skipIf(!HAS_ROOT)('a variable is either a setting or internal, never both', () => {
    const doc = parseTemplate(text(TEMPLATE));
    expect([...doc.internal].filter((n) => doc.settings.has(n))).toEqual([]);
  });

  it.skipIf(!HAS_ROOT || !existsSync(DOTENV))('.env sets only settings example.env documents (a misspelt name is never silently ignored)', () => {
    const tpl = parseTemplate(text(TEMPLATE));
    const env = parseTemplate(text(DOTENV));
    // .env is the file of an installation: it may leave out a setting (its default applies; the start
    // refuses a missing required one, such as ADMIN_PASSWORD) or turn on optional ones (S3_TIMEOUT_S,
    // SITE_NAME_EN…), but a name nobody reads is a mistake
    expect([...env.active].filter((n) => !tpl.settings.has(n)), 'set in .env but not documented in example.env').toEqual([]);
  });

  it.skipIf(!HAS_ROOT)('every example credential of example.env is marked to be replaced', () => {
    const lines = text(TEMPLATE).split('\n');
    for (const name of ['ADMIN_PASSWORD', 'INITIAL_USER_PASSWORD', 'DB_PASSWORD', 'S3_SECRET_KEY', 'BACKUP_DB_PASSWORD']) {
      const line = lines.find((l) => l.startsWith(`${name}=`)) ?? '';
      expect(line, name).toMatch(/=change-this/);
    }
    // Generated when empty: never an example value that could be kept by mistake
    for (const name of ['JWT_SECRET', 'GATEWAY_SECRET', 'VAPID_PRIVATE_KEY'])
      expect(
        lines.find((l) => l.startsWith(`${name}=`)),
        name,
      ).toBe(`${name}=`);
  });

  it.skipIf(!HAS_ROOT)('the examples of credentials are placeholders too (never a value that could be real)', () => {
    const secret = /^#+\s{2,}(ADMIN_PASSWORD|INITIAL_USER_PASSWORD|DB_PASSWORD|S3_SECRET_KEY|BACKUP_DB_PASSWORD|JWT_SECRET|GATEWAY_SECRET|SECRETS_KEY|VAPID_PRIVATE_KEY)=(.*)$/;
    const url = /^#+\s{2,}(DATABASE_URL|BACKUP_DATABASE_URL)=\w+:\/\/[^:/]+:([^@]*)@/;
    let seen = 0;
    for (const line of text(TEMPLATE).split('\n')) {
      const m = secret.exec(line) ?? url.exec(line);
      if (!m) continue;
      seen++;
      expect(m[2] === '' || /^(change-this|REPLACE_WITH_)/.test(m[2] ?? ''), line).toBe(true);
    }
    expect(seen).toBeGreaterThanOrEqual(10);
  });

  it.skipIf(!HAS_ROOT)('retired settings are absent (SHARE_*, MySQL/MariaDB profiles, PUBLIC_URL, old *_REPLICAS)', () => {
    const doc = parseTemplate(text(TEMPLATE));
    for (const old of ['SHARE_BASE_URL', 'SHARE_SUBDOMAIN', 'PUBLIC_URL', 'API_REPLICAS', 'WEB_REPLICAS']) expect(doc.settings.has(old), old).toBe(false);
    const compose = text(join(ROOT, 'compose.yml'));
    expect(compose).not.toMatch(/mysql|mariadb/i);
    expect(compose).not.toMatch(/\.\/data:/);
  });
});
