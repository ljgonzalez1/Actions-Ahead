import { readFileSync } from 'node:fs';

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const example = read('example.env');
const template = read('template.env');
const errors = [];
const values = new Map();

for (const [index, line] of example.split(/\r?\n/).entries()) {
  if (!line.trim() || line.trimStart().startsWith('#')) continue;
  const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
  if (!match) errors.push(`example.env:${index + 1}: invalid assignment`);
  else if (values.has(match[1])) errors.push(`example.env:${index + 1}: duplicate ${match[1]}`);
  else values.set(match[1], match[2]);
}
if (example !== template) errors.push('example.env and template.env differ');

const automatic = new Set(['BUILD_ID', 'NODE_ENV', 'HOST', 'PORT', 'DATA_DIR', 'GATEWAY_KEY_FILE', 'GATEWAY_REQUIRED', 'APP_VERSION', 'PATH']);
const readers = new Set([...read('compose.yml').matchAll(/(?<!\$)\$\{([A-Z][A-Z0-9_]*)(?=[:?}])/g)].map((match) => match[1]));
for (const file of ['api/src/config/env.ts', 'api/src/services/backup/connections.ts', 'web/serve/server.mjs']) {
  for (const match of read(file).matchAll(/\b(?:process\.env|env)(?:\[['"]([A-Z][A-Z0-9_]*)['"]\]|\.([A-Z][A-Z0-9_]*))/g)) readers.add(match[1] ?? match[2]);
}
for (const key of [...readers].sort()) {
  if (!values.has(key) && !automatic.has(key)) errors.push(`example.env is missing ${key}`);
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else console.log(`Environment examples match (${values.size} variables, ${readers.size} literal readers checked).`);
