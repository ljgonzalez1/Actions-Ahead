import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { anchors, check, linkProblems, links, markdownFiles, prose, readmeProblems, slug } from '../check-docs.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'ap-docs-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

describe('slugs of headings (as GitHub writes them)', () => {
  it('lowercases, drops punctuation and emoji, and turns spaces into hyphens', () => {
    assert.equal(slug('Quick start'), 'quick-start');
    assert.equal(slug('🚀 Deployment'), '-deployment');
    assert.equal(slug('Settings (.env and example.env)'), 'settings-env-and-exampleenv');
    assert.equal(slug("What's new in Action Plan?"), 'whats-new-in-action-plan');
    assert.equal(slug('Español y Français'), 'español-y-français');
    assert.equal(slug('snake_case and kebab-case'), 'snake_case-and-kebab-case');
  });

  it('numbers repeated headings and reads explicit anchors', () => {
    const a = anchors('# Title\n## Use\n## Use\n```\n## not a heading\n```\n<a id="custom"></a>\n## [Linked](x.md) heading\n');
    assert.deepEqual([...a].sort(), ['custom', 'linked-heading', 'title', 'use', 'use-1']);
  });
});

describe('links', () => {
  it('ignores code blocks and inline code', () => {
    const text = 'See [a](a.md) and `[b](b.md)`.\n```\n[c](c.md)\n```\n![img](assets/x.webp "title")\n[ref]: <docs/y.md>\n<img src="assets/z.svg" alt="">\n<picture><source srcset="assets/d.webp 1x, assets/d2.webp 2x"></picture>\n';
    assert.deepEqual(links(text).map((l) => l.target), ['a.md', 'assets/x.webp', 'docs/y.md', 'assets/z.svg', 'assets/d.webp', 'assets/d2.webp']);
    assert.equal(prose('x\n```js\nconst y = 1;\n```\nz').split('\n').filter(Boolean).join(','), 'x,z');
  });

  it('reports missing files, missing anchors and paths outside the repository', () => {
    mkdirSync(join(tmp, 'docs'), { recursive: true });
    writeFileSync(join(tmp, 'docs', 'guide.md'), '# Guide\n## Install it\n');
    writeFileSync(join(tmp, 'LICENSE'), 'MIT');
    const file = join(tmp, 'README.md');
    const text = [
      '[ok](docs/guide.md#install-it)',
      '[root](/LICENSE)',
      '[self](#top)',
      '[missing](docs/none.md)',
      '[bad anchor](docs/guide.md#uninstall)',
      '[outside](../../etc/passwd)',
      '[web](https://example.org/x)',
      '[mail](mailto:someone@example.org)',
      '<a id="top"></a>',
    ].join('\n');
    const problems = linkProblems(file, text, { root: tmp });
    assert.equal(problems.length, 3, problems.join('\n'));
    assert.match(problems[0], /^4: link «docs\/none\.md»/);
    assert.match(problems[1], /^5: anchor «#uninstall»/);
    assert.match(problems[2], /^6: .*outside the repository/);
  });
});

describe('the shape of the README', () => {
  const good = '# Action Plan\n\nRuns on 2 cores and 4 GB.\n\n## 🚀 Deploy\n### 🧪 Tests\n[MIT](/LICENSE)\n```\n# not a heading\n```\n';
  it('accepts the expected shape', () => assert.deepEqual(readmeProblems(good), []));
  it('reports a wrong title, headings without emoji, a second level-1 heading, the licence and the requirements', () => {
    const problems = readmeProblems('# Action Plan v1\n## Deploy\n# Again\n');
    assert.equal(problems.length, 5, problems.join('\n'));
  });
});

describe('the repository', () => {
  it('lists its Markdown files without dependencies or build output', () => {
    const files = markdownFiles();
    assert.ok(files.some((f) => f.endsWith('README.md')));
    assert.ok(!files.some((f) => f.includes('node_modules')));
  });

  it('has no broken link, anchor or image, and an up-to-date settings reference', () => {
    assert.deepEqual(check(), []);
  });
});
