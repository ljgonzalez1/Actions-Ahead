import { FORMAT_VERSION, type LocaleCode, PRIORITY_LEVELS, PROGRESS_STATUSES } from '@plan/config';
import { findRegionalSlips } from '@plan/i18n/regional';
import { describe, expect, it } from 'vitest';
import { WORD_SETS, wordsFor } from '../src/docs/text/index.ts';
import { TECH, type TechContext } from '../src/docs/text/tech.ts';

/**
 * REQ_LANGUAGES_THREE and the owner's request on regional variants, for the document for assistants. The
 * instructions are English with American spelling, like the base locale (except the fixed value
 * «cancelled» of the plan format, kept with its double «l» so it is never copied wrongly into a file); the
 * words of the examples follow the region of the person: en-US, en-GB (its own variant), es-CL, fr-CA,
 * pt-BR. Part 0 lives in the interface messages (m.areas.docx) and is checked by shared/i18n.
 */

const CONTEXT: TechContext = {
  create: false,
  code: 'ABCDEFGHJKLM',
  file: 'plan.2027-01-02_09.00.yaml',
  base: 'plan.2027-01-02_09.00',
  language: 'Spanish',
  l: {
    format: FORMAT_VERSION,
    uid: 64,
    stepKeyMax: 48,
    lineKeyMin: 2,
    lineKeyMax: 6,
    tabKeyMax: 32,
    tabs: 100,
    lines: 1000,
    groups: '10,000',
    groupDepth: 16,
    repeat: 1000,
    retryDefault: 100,
    retryMax: '10,000',
    nodesPerFile: '16,384',
    assistantNodes: '10,000',
    planNodes: '1,048,576',
    yamlBytes: '64 MiB (67,108,864 bytes)',
    parts: 256,
    icons: 'house, heart-pulse',
    priorities: PRIORITY_LEVELS.join(', '),
    statuses: PROGRESS_STATUSES.join(', '),
  },
};

function texts(v: unknown, path = '', out: Array<[string, string]> = []): Array<[string, string]> {
  if (typeof v === 'string') out.push([path, v]);
  else if (typeof v === 'function') {
    texts((v as (a: unknown) => unknown)(CONTEXT), path, out);
    texts((v as (a: unknown) => unknown)({ ...CONTEXT, create: true }), `${path}(create)`, out);
  } else if (Array.isArray(v)) v.forEach((x, i) => texts(x, `${path}[${i}]`, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) texts(x, path ? `${path}.${k}` : k, out);
  return out;
}

/**
 * The title with a colon of the edge cases: the loader turns a non-breaking space into a plain one, so the
 * example keeps the plain space the person would type (edge.cases.ts checks the title as loaded)
 */
const KEPT_AS_TYPED = new Set(['Appeler : la banque']);

const LOCALE_OF: Readonly<Record<string, LocaleCode>> = { 'en-US': 'en_US', 'en-GB': 'en_GB', 'es-CL': 'es_CL', 'fr-CA': 'fr_CA', 'pt-BR': 'pt_BR' };

const slips = (locale: LocaleCode, all: Array<[string, string]>) => all.filter(([, t]) => !KEPT_AS_TYPED.has(t)).flatMap(([path, t]) => findRegionalSlips(locale, t, 'doc').map((s) => `${path}: «${s.match}» (${s.rule}; write ${s.hint})`));

describe('document for assistants: regional usage (REQ_LANGUAGES_THREE)', () => {
  it('the English instructions follow the base locale (American spelling), «cancelled» being the fixed value of the format', () => {
    const all = texts(TECH).map(([p, t]) => [p, t.replace(/\bcancelled\b/g, 'CANCELLED_VALUE')] as [string, string]);
    expect(all.length).toBeGreaterThan(250);
    expect(slips('en_US', all)).toEqual([]);
    // The prose never writes the American «canceled»: a file must say «cancelled»
    expect(texts(TECH).filter(([, t]) => /\bcanceled\b/.test(t) && !t.includes('state: canceled'))).toEqual([]);
  });

  it.each(WORD_SETS.map((w) => [w.language, w] as const))('the words of the examples in %s follow that region', (language, w) => {
    const locale = LOCALE_OF[language];
    if (!locale) throw new Error(language);
    const all = [...texts(w.example, 'example'), ...texts(w.edge, 'edge'), ...texts({ ...w.catalog, money: undefined }, 'catalog')];
    expect(all.length).toBeGreaterThan(140);
    expect(slips(locale, all)).toEqual([]);
  });

  it('every region of a language gets its words, and an unknown one American English', () => {
    expect(wordsFor('en-GB')).not.toBe(wordsFor('en_US'));
    expect(wordsFor('en-GB').catalog.playLine).toBe('Theatre group');
    expect(wordsFor('en-US').catalog.playLine).toBe('Theater group');
    expect(wordsFor('es-CL').language).toBe('es-CL');
    expect(wordsFor('fr-CA').language).toBe('fr-CA');
    expect(wordsFor('pt-BR').language).toBe('pt-BR');
    expect(wordsFor('de').language).toBe('en-US');
    // Money in the currency of the region
    expect(wordsFor('es_CL').catalog.money.currency).toBe('CLP');
    expect(wordsFor('en_GB').catalog.money.currency).toBe('GBP');
  });

  it('every set of words has the same keys (the examples are built the same way in every language)', () => {
    const shape = (v: unknown): unknown => (v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)])) : typeof v);
    const base = shape(wordsFor('en_US'));
    for (const w of WORD_SETS) expect(shape(w), w.language).toEqual(base);
  });
});
