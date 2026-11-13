import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXAMPLE_LANGUAGES, EXAMPLE_REFERENCE_LANGUAGE, FILES, exampleIdOf, type ExampleLanguage } from '@plan/config';
import { buildExamplePrompt } from '../src/docs/examplePrompts.ts';
import { SCENARIOS_BY_LANGUAGE } from '../src/docs/scenarios.ts';
import { TECH } from '../src/docs/text/tech.ts';
import { readDocx, xmlProblems } from './docx.reader.ts';

/**
 * The prompt.docx of examples/<language> are the documents the app generates for their scenarios
 * (owner's request: «every example of examples/ with its prompt.docx»; one folder per language: es,
 * en and pt). They are reproducible, so a test fails when one is stale: run `npm run docs` after
 * changing the document. «The same document» is the same entries, in the same order, with the same
 * uncompressed bytes: the compressed bytes also depend on the deflate library that wrote them (another
 * version of it compresses the same XML differently), which says nothing about the document.
 */

/** The entries of a .docx in their order, uncompressed */
function entriesOf(files: Record<string, Uint8Array>): [string, Buffer][] {
  return Object.entries(files).map(([name, data]) => [name, Buffer.from(data)]);
}

const EXAMPLES = join(__dirname, '../../..', FILES.examplesDir);

/** The heading of Part 0 in the language of each folder of examples */
const PART0: Record<ExampleLanguage, string> = { es: 'PARTE 0 · PARA TI', en: 'PART 0 · FOR YOU', pt: 'PARTE 0 · PARA VOCÊ' };

describe('the prompt.docx of every example is up to date, in the language of its folder', () => {
  const cases = EXAMPLE_LANGUAGES.flatMap((lang) =>
    existsSync(join(EXAMPLES, lang))
      ? readdirSync(join(EXAMPLES, lang))
          .filter((n) => {
            const id = exampleIdOf(lang, n);
            return !!id && !!SCENARIOS_BY_LANGUAGE[lang][id] && existsSync(join(EXAMPLES, lang, n, 'tasks.yaml'));
          })
          .map((n) => [lang, n] as [ExampleLanguage, string])
      : [],
  );

  it('every example with a scenario has its prompt in every language (create, and the updates of «update-without-deleting» and «feature-tour»)', () => {
    for (const lang of EXAMPLE_LANGUAGES) expect(cases.filter(([l]) => l === lang).length, lang).toBeGreaterThanOrEqual(14);
    for (const [lang, n] of cases) expect(existsSync(join(EXAMPLES, lang, n, 'prompt.docx')), `${lang}/${n}`).toBe(true);
    for (const lang of EXAMPLE_LANGUAGES) {
      for (const id of ['update-without-deleting', 'feature-tour']) expect(typeof SCENARIOS_BY_LANGUAGE[lang][id], `${lang}/${id}`).toBe('object');
      // The same requests in every language
      expect(Object.keys(SCENARIOS_BY_LANGUAGE[lang]).sort(), lang).toEqual(Object.keys(SCENARIOS_BY_LANGUAGE[EXAMPLE_REFERENCE_LANGUAGE]).sort());
    }
  });

  it.each(cases)('%s/%s: prompt.docx is what npm run docs generates', async (lang, name) => {
    const fresh = await buildExamplePrompt(name, readFileSync(join(EXAMPLES, lang, name, 'tasks.yaml'), 'utf8'), lang);
    if (!fresh) throw new Error(name);
    const committed = readFileSync(join(EXAMPLES, lang, name, 'prompt.docx'));
    const d = readDocx(committed);
    expect(xmlProblems(d.xml)).toEqual([]);
    expect(d.text).toContain(PART0[lang]);
    expect(d.text).toContain(fresh.mode === 'update' ? TECH.partD.headingUpdate : TECH.partD.headingCreate);
    const stale = `${lang}/${name}/prompt.docx is stale: run npm run docs`;
    const want = entriesOf(readDocx(fresh.data).files);
    const have = entriesOf(d.files);
    expect(have.map(([n]) => n), stale).toEqual(want.map(([n]) => n));
    for (const [i, [n, data]] of want.entries()) expect(Buffer.compare(have[i]![1], data), `${stale} (${n})`).toBe(0);
  });
});
