import { access, readFile, stat } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const docs = ['README.md', 'API.md', 'V8_VERIFICATION.md', 'V8_ACCEPTANCE.md', 'qa/README.md', 'data/README.md', 'deploy/README.md', 's3/README.md', 'web/PWA.md'];
const missing = [];
let checked = 0;

async function checkTarget(doc, target) {
  if (/^(?:[#]|\w[\w+.-]*:|\/\/)/.test(target)) return;
  let path;
  try {
    path = decodeURIComponent(target.replace(/^<|>$/g, '').split('#', 1)[0]);
  } catch {
    missing.push(`${doc} contains an invalid link (${target})`);
    return;
  }
  if (!path) return;
  const absolute = resolve(root, dirname(doc), path);
  const local = relative(root, absolute);
  if (local === '..' || local.startsWith(`..${sep}`)) {
    missing.push(`${doc} points outside the repository (${target})`);
    return;
  }
  try {
    await access(absolute);
    checked++;
  } catch {
    missing.push(`${doc} points to ${target}`);
  }
}

for (const doc of docs) {
  const body = await readFile(resolve(root, doc), 'utf8').catch((error) => {
    missing.push(`${doc} could not be read (${error.code ?? 'unknown error'})`);
    return '';
  });
  const source = body.replace(/^```[^\n]*\n[\s\S]*?^```[ \t]*$/gm, '');
  const references = source.matchAll(/\[[^\]\n]*\]\(\s*(<[^>\n]+>|[^\s)]+)(?:\s+"[^"\n]*")?\s*\)/g);
  for (const match of references) await checkTarget(doc, match[1]);
  // Deployment files called out in prose are also navigable entry points.
  for (const match of source.matchAll(/`((?:\.github\/workflows\/|deploy\/|gateway\/|data\/schema\/)[\w./-]+|(?:example|template)\.env|V8_VERIFICATION\.md)`/g)) {
    const candidate = resolve(root, match[1]);
    if (!(await stat(candidate).catch(() => undefined))?.isFile()) missing.push(`${doc} refers to ${match[1]}`);
    else checked++;
  }
}

if (missing.length) {
  console.error(missing.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`Checked ${checked} local links and deployment references.`);
}
