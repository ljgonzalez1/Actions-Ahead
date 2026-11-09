import { LOCALES } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { loadPlanText } from '@plan/core/file';
import { exampleYaml } from '../src/docs/assistant.ts';
import { EDGE_CASES } from '../src/docs/edge.ts';
import { docText } from '../src/docs/text/index.ts';
import { claims, holds } from './edge.cases.ts';
import { NOW } from './edge.harness.ts';

/**
 * B.19 of the document for assistants shows, case by case, what is right (✓) and the usual
 * mistakes (✗). Every fragment is put into a whole plan and loaded as the app loads a file: a ✓
 * loads without warnings and a ✗ is rejected, warned about or read differently. In every language
 * (the fragments carry the texts of each one: options, titles with «:» or quotes…).
 */

const TEXTS = [...new Map(LOCALES.map((l) => [docText(l.code), l.code])).entries()];

describe('the cases of B.19 say what the app does', () => {
  it('every case has an example that is right', () => {
    for (const [t] of TEXTS) {
      const keys = new Set(claims(t).filter((c) => c.mark === '✓').map((c) => c.key));
      expect([...keys].sort()).toEqual([...EDGE_CASES].sort());
    }
  });

  it('the complete example of B.17 loads without warnings in every language', () => {
    for (const [t, code] of TEXTS) {
      const r = loadPlanText(exampleYaml(t), { now: NOW });
      expect(r.issues.filter((i) => i.severity !== 'info').map((i) => `${i.code} ${JSON.stringify(i.params)}`), code).toEqual([]);
      expect(r.ok, code).toBe(true);
    }
  });

  for (const [t, code] of TEXTS)
    it(`in ${t.language} (${code})`, () => {
      const wrong = claims(t)
        .map((c) => ({ c, o: c.run() }))
        .filter(({ c, o }) => !holds(c, o))
        .map(({ c, o }) => `${c.key} ${c.mark} ${c.fragment}\n  expected ${c.expect.kind}${'code' in c.expect ? ` ${c.expect.code}` : ''}; got ok=${o.ok} errors=[${o.errors.join(', ')}] warnings=[${o.warnings.join(', ')}]`);
      expect(wrong, wrong.join('\n')).toEqual([]);
    });
});
