import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { codeLines, findShellScripts, lint, staticProblems } from '../lint-sh.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'ap-lint-sh-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
const file = (name, text) => {
  const p = join(tmp, name);
  writeFileSync(p, text);
  return p;
};

describe('lint-sh', () => {
  it('finds every shell script of the repository, the gateway envsh and the entrypoints included', () => {
    const found = findShellScripts().map((p) => p.replace(/\\/g, '/'));
    for (const name of ['src/docker/ensure-packages.sh', 'src/docker/run-as.sh', 'src/gateway/12-gateway-key.envsh', 'src/s3/docker-entrypoint.sh', 'src/backend/docker-entrypoint.sh']) {
      assert.ok(found.some((p) => p.endsWith(name)), name);
    }
    assert.ok(!found.some((p) => p.includes('/node_modules/')));
  });

  it('accepts a plain POSIX script', () => {
    assert.deepEqual(staticProblems('#!/bin/sh\nset -eu\nif [ "$1" = x ]; then echo ok; fi\n'), []);
  });

  it('reports bashisms in code, but not in comments or here-documents', () => {
    const text = [
      '#!/bin/sh',
      '# [[ in a comment is fine ]]',
      'cat <<EOF',
      'function inside a here-document is text [[ ]]',
      'EOF',
      'if [[ -n "$x" ]]; then :; fi',
      'function f { :; }',
      'source ./lib.sh',
      'arr=(a b)',
      'cat <<< "$x"',
      'echo "${x//a/b}"',
      'cmd &> /dev/null',
      "printf $'\\t'",
      'if [ "$a" == b ]; then :; fi',
      'echo -e "x"',
      '',
    ].join('\n');
    const lines = staticProblems(text).map((p) => Number(p.split(':')[0]));
    assert.deepEqual(lines, [6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  });

  it('reports the shebang, CR line endings, a BOM and a missing final newline', () => {
    const problems = staticProblems('﻿#!/bin/bash\r\necho x');
    assert.ok(problems.some((p) => p.includes('byte order mark')));
    assert.ok(problems.some((p) => p.includes('#!/bin/sh')));
    assert.ok(problems.some((p) => p.includes('CR line ending')));
    assert.ok(problems.some((p) => p.includes('no newline')));
  });

  it('keeps line numbers while dropping comments and here-document bodies', () => {
    const lines = codeLines('a # comment\ncat <<-X\n\tbody\n\tX\nb "#not" c\n');
    assert.deepEqual(lines.map((l) => [l.n, l.code.trim()]), [[1, 'a'], [2, 'cat <<-X'], [5, 'b "#not" c'], [6, '']]);
  });

  it('runs sh -n on each file', () => {
    const good = file('good.sh', '#!/bin/sh\necho ok\n');
    const bad = file('bad.sh', '#!/bin/sh\nif then fi fi\n');
    assert.deepEqual(lint([good], { shellcheck: 'skip' }), []);
    const problems = lint([bad], { shellcheck: 'skip' });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /sh -n/);
  });

  it('only demands ShellCheck when asked to', () => {
    const good = file('again.sh', '#!/bin/sh\necho ok\n');
    const logs = [];
    const savedPath = process.env.PATH;
    process.env.PATH = tmp;
    try {
      // Without shellcheck (and without sh on PATH: the syntax check reports itself)
      const auto = lint([good], { shellcheck: 'auto', log: (m) => logs.push(m) });
      const required = lint([good], { shellcheck: 'required', log: () => {} });
      assert.ok(logs.some((m) => m.includes('not installed')));
      assert.ok(required.some((p) => p.includes('SHELLCHECK=required')));
      assert.ok(!auto.some((p) => p.includes('SHELLCHECK=required')));
    } finally {
      process.env.PATH = savedPath;
    }
  });
});
