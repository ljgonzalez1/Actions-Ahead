import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildExamplePrompt } from '../src/docs/examplePrompts.ts';
import { SCENARIOS } from '../src/docs/scenarios.ts';
import { TECH } from '../src/docs/text/tech.ts';
import { readDocx, xmlProblems } from './docx.reader.ts';

/**
 * The prompt.docx of data/examples are the documents the app generates for their scenarios (owner: «los
 * ejemplos en data/examples/*, cada uno con su prompt.docx»). They are reproducible, so a test fails when one
 * is stale: run `npm run docs` after changing the document.
 */

const EXAMPLES = join(__dirname, '../../data/examples');

describe('the prompt.docx of every example is up to date', () => {
  const names = readdirSync(EXAMPLES).filter((n) => SCENARIOS[n] && existsSync(join(EXAMPLES, n, 'tasks.yaml')));

  it('every example with a scenario has its prompt (create, and the update of «actualizar-sin-borrar»)', () => {
    expect(names.length).toBeGreaterThanOrEqual(13);
    for (const n of names) expect(existsSync(join(EXAMPLES, n, 'prompt.docx')), n).toBe(true);
    expect(typeof SCENARIOS['actualizar-sin-borrar']).toBe('object');
  });

  it.each(names)('%s: prompt.docx is what npm run docs generates', async (name) => {
    const fresh = await buildExamplePrompt(name, readFileSync(join(EXAMPLES, name, 'tasks.yaml'), 'utf8'));
    if (!fresh) throw new Error(name);
    const committed = readFileSync(join(EXAMPLES, name, 'prompt.docx'));
    const d = readDocx(committed);
    expect(xmlProblems(d.xml)).toEqual([]);
    expect(d.text).toContain('PARTE 0 · PARA TI');
    expect(d.text).toContain(fresh.mode === 'update' ? TECH.partD.headingUpdate : TECH.partD.headingCreate);
    expect(Buffer.compare(committed, fresh.data), `${name}/prompt.docx is stale: run npm run docs`).toBe(0);
  });
});
