import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SRC = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const ROOT = dirname(SRC);
const compose = readFileSync(join(ROOT, 'compose.yml'), 'utf8');
const runSh = readFileSync(join(SRC, 'app', 'e2e', 'run.sh'), 'utf8');

describe('the throw-away stack of qa:e2e', () => {
  it('replaces (never adds to) the env_file of every service that reads the .env of an installation', () => {
    assert.match(compose, /x-backend: &backend[\s\S]*?env_file:\n\s+- \.env\n/);
    const readers = [...compose.matchAll(/^ {2}([a-z0-9-]+):\n {4}<<: \*backend$/gm)].map((m) => m[1]);
    assert.deepEqual(readers, ['migrate', 'backend', 'backup']);
    for (const s of readers) assert.match(runSh, new RegExp(`\\n  ${s}:\\n    env_file: !override \\["\\$HERE/e2e\\.env"\\]`), `${s} keeps the .env of an installation`);
  });

  it('reads its variables from e2e.env and removes only the volumes of its own project', () => {
    assert.match(runSh, /--env-file "\$HERE\/e2e\.env"/);
    assert.match(runSh, /PROJECT="ape2e"/);
    assert.match(runSh, /docker volume rm "\$\{PROJECT\}_\$\{v\}"/);
    assert.doesNotMatch(runSh, /down[^\n]*(-v|--volumes)/);
  });
});
