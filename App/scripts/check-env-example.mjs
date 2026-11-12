/** Keep the public sample aligned with Compose and the server's actual environment readers. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (name) => readFileSync(resolve(root, name), 'utf8');
const example = read('example.env');
const template = read('template.env');
const errors = [];

// A commented alternative is documented but does not modify the example's default profile.
const entries = [...example.matchAll(/^([A-Z][A-Z_0-9]*)=(.*)$/gm)];
const defined = new Map();
for (const [, name, value] of entries) {
  if (defined.has(name)) errors.push(`example.env: duplicate assignment ${name}`);
  defined.set(name, value);
}
const documented = new Set([...defined.keys(), ...[...example.matchAll(/^#\s*([A-Z][A-Z_0-9]*)=/gm)].map((match) => match[1])]);
const usedInCompose = [...read('compose.yml').matchAll(/\$\{([A-Z][A-Z_0-9]*)/g)].map((match) => match[1]);
const usedInApi = [...read('api/src/config/env.ts').matchAll(/env\[['"]([A-Z][A-Z_0-9]*)['"]\]/g)].map((match) => match[1]);

// These values are injected internally by a container and are not user-facing .env options.
const internal = new Set(['GATEWAY_KEY', 'POSTGRES_DB', 'POSTGRES_USER', 'NGINX_LOCAL_RESOLVERS', 'NODE_ENV']);
for (const key of new Set([...usedInCompose, ...usedInApi])) {
  if (!internal.has(key) && !documented.has(key)) errors.push(`example.env: undocumented environment reader ${key}`);
}

for (const key of ['COMPOSE_PROFILES', 'DB_CLIENT', 'DB_PASSWORD', 'ADMIN_USERNAME', 'ADMIN_PASSWORD', 'S3_ENDPOINT', 'S3_BUCKET', 'MAX_UPLOAD_BYTES', 'PLAN_STEPS_MAX', 'GATEWAY_BODY_MAX']) {
  if (!defined.has(key)) errors.push(`example.env: missing base profile setting ${key}`);
}
if (defined.get('MAX_UPLOAD_BYTES') !== '67108864') errors.push('example.env: YAML limit must be 64 MiB');
if (defined.get('PLAN_STEPS_MAX') !== '1048576') errors.push('example.env: plan limit must be 1048576');
if (defined.get('GATEWAY_BODY_MAX') !== '134217728') errors.push('example.env: gateway body limit must be 128 MiB');
if (example !== template) errors.push('example.env and template.env differ; update both intentionally');

if (errors.length) {
  for (const error of errors) console.error(error);
  process.exitCode = 1;
} else {
  console.log(`Environment example OK (${defined.size} base variables, ${new Set([...usedInCompose, ...usedInApi]).size} reader names checked).`);
}
