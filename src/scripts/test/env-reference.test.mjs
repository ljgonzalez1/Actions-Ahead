import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { END, EXAMPLE, START, firstSentence, parse, render, stale, update } from '../env-reference.mjs';

const SAMPLE = [
  '### ======',
  '###  header',
  '### ======',
  '',
  '### ---- Accounts (REQ_X) ----------',
  '## ADMIN_USERNAME: The administrator: manages accounts. Written again at every',
  '## start.',
  '## Read by: backend and migrate (env_file), at start.',
  '## REQUIRED.',
  '## Examples:',
  '##     ADMIN_USERNAME=root',
  'ADMIN_USERNAME=admin',
  '',
  '## LOG_LEVEL: How much | is written.',
  '## Read by: backend, at start.',
  '## Default: info.',
  '# LOG_LEVEL=info',
  '### ======',
  '###  Variants',
  '### ======',
  '## NOT_A_SETTING: ignored',
  'NOT_A_SETTING=1',
].join('\n');

describe('the reference of the settings', () => {
  it('reads sections, settings, defaults and readers from example.env', () => {
    const [accounts, ...rest] = parse(SAMPLE);
    assert.equal(rest.length, 0);
    assert.equal(accounts.title, 'Accounts');
    assert.deepEqual(
      accounts.settings.map((s) => [s.name, s.fallback, s.readBy]),
      [['ADMIN_USERNAME', 'REQUIRED', 'backend and migrate (env_file), at start.'], ['LOG_LEVEL', 'info.', 'backend, at start.']],
    );
    assert.equal(accounts.settings[0].text, 'The administrator: manages accounts. Written again at every start.');
  });

  it('keeps the first sentence of the documentation', () => {
    assert.equal(firstSentence('The administrator: manages accounts. Written again.'), 'The administrator: manages accounts.');
    assert.equal(firstSentence('Port of the API (3001).'), 'Port of the API (3001).');
    assert.ok(firstSentence('x'.repeat(400)).length <= 220);
  });

  it('renders escaped tables between the markers and replaces only that part', () => {
    const md = render(parse(SAMPLE));
    assert.ok(md.startsWith(START) && md.endsWith(END));
    assert.match(md, /\| `LOG_LEVEL` \| info\. \| backend, at start\. \| How much \\\| is written\. \|/);
    const guide = `# Guide\n\nintro\n\n${START}\nold\n${END}\n\nafter\n`;
    const next = update(guide, SAMPLE);
    assert.ok(next.startsWith('# Guide\n\nintro\n\n') && next.endsWith('\n\nafter\n'));
    assert.throws(() => update('# no markers', SAMPLE), /markers/);
  });

  it('documents every setting of the real example.env, and docs/environment.md is up to date', () => {
    const sections = parse(readFileSync(EXAMPLE, 'utf8'));
    const names = sections.flatMap((s) => s.settings.map((v) => v.name));
    assert.ok(names.length > 100);
    assert.equal(new Set(names).size, names.length, 'every setting is documented once');
    for (const s of sections) for (const v of s.settings) assert.ok(v.readBy, `${v.name} says who reads it`);
    assert.equal(stale(), null);
  });
});
