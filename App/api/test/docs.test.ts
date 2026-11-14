import { FALLBACK_LOCALE, LOCALES, YAML_PARTS } from '@plan/config';
import { loadPlanParts, loadPlanText } from '@plan/core/file';
import { assistantSuggestions, importMessages } from '@plan/i18n';
import { localeSync } from '@plan/i18n/all';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildAssistantDocx, uiLocale, uploadPath } from '../src/docs/assistant.ts';
import { DOC_LANGUAGES, docText } from '../src/docs/text/index.ts';
import type { Limits } from '../src/docs/text/types.ts';
import { exampleParts, exampleV8Plan } from '../src/docs/v8Examples.ts';

const LIMITS: Limits & { icons: string; priorities: string } = { uid: 64, lineMin: 2, lineMax: 5, stepMax: 40, tabs: 12, tabKeyMax: 12, steps: 500, lines: 40, format: 8, icons: 'home, money', priorities: 'high, normal, secondary, optional' };
const ARGS = { date: '2027-01-02', app: 'Action Plan', plan: 'Plan X', path: 'Settings → Plan → Upload a plan (YAML)', ...LIMITS };
type Fn = (a: typeof ARGS) => unknown;

/** Every text of a document, with its functions called */
function texts(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (typeof v === 'function') texts((v as Fn)(ARGS), out);
  else if (Array.isArray(v)) for (const x of v) texts(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) texts(x, out);
  return out;
}

/** How many items every list has (the lists of typical mistakes are free in every language) */
function shape(v: unknown, path = '', out: Record<string, number> = {}): Record<string, number> {
  if (typeof v === 'function') return shape((v as Fn)(ARGS), path, out);
  if (Array.isArray(v)) {
    out[path] = v.length;
    return out;
  }
  if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      const full = path ? `${path}.${k}` : k;
      if (full !== 'english.pairs') shape(x, full, out);
    }
  }
  return out;
}

const BASES = [...new Set(LOCALES.map((l) => l.language))];

describe('document for assistants in every language', () => {
  it('there is a text for every language of the interface', () => {
    for (const b of BASES) expect(DOC_LANGUAGES).toContain(b);
  });

  it('every language has the same parts and the same number of rules as English', () => {
    const en = shape(docText('en'));
    for (const l of LOCALES) expect(shape(docText(l.code)), l.code).toEqual(en);
  });

  it('no text is empty or has unfinished pieces', () => {
    for (const l of LOCALES) {
      for (const s of texts(docText(l.code))) {
        expect(s.trim().length, `${l.code}: empty text`).toBeGreaterThan(0);
        expect(s, l.code).not.toMatch(/\$\{|undefined|NaN|\[object/);
      }
    }
  });

  it('keys and fixed values stay in English in every language', () => {
    const fixed = ['«requires: none»', '«type: wait»', '«state: done»', '«state: pending»', '«restarts»', '«mode: lines»', '«remove_lines:', 'auto_complete', 'blocked_if', 'shared_with', '«format: 8»', 'today + 1 w', 'A and B'];
    for (const b of BASES) {
      const all = texts(docText(b)).join('\n');
      for (const f of fixed) expect(all, `${b}: ${f}`).toContain(f);
    }
  });

  it('uses the Brazilian vocabulary and accepts Portuguese tags', () => {
    const br = texts(docText('pt_BR')).join('\n');
    expect(br).toMatch(/\barquivo\b/);
    expect(br).not.toMatch(/\bficheiro\b|base de dados|\bseparador/);
    expect(docText('pt')).toBe(docText('pt_BR'));
    expect(docText('pt-PT')).toBe(docText('pt_BR'));
    expect(docText('fr-CA')).toBe(docText('en-GB'));
    expect(docText('constructor')).toBe(docText('en-GB'));
  });

  it('the place to upload a plan uses the names of the interface of each locale', () => {
    expect(uiLocale('es-CL')).toBe('es_CL');
    expect(uiLocale('fr')).toBe(FALLBACK_LOCALE);
    expect(uiLocale('xx')).toBe(FALLBACK_LOCALE);
    for (const l of LOCALES) {
      const s = localeSync(l.code).m.docs;
      expect(uploadPath(l.code)).toBe(`«${s.title} → ${localeSync(l.code).m.routes.modify}»`);
      expect(uploadPath(l.code, 'create')).toBe(`«${s.title} → ${localeSync(l.code).m.routes.replace}»`);
    }
    // Regional variants may legitimately use identical labels in the navigation.
  });

  const xmlOf = async (o: Partial<Parameters<typeof buildAssistantDocx>[0]> & { locale: string }) => {
    const data = await buildAssistantDocx({ mode: 'create', request: 'Una prueba', yaml: 'format: 8\n', today: '2027-01-02', planTitle: 'Plan', appName: 'Action Plan', ...o });
    const files = unzipSync(new Uint8Array(data));
    return { xml: strFromU8(files['word/document.xml'] ?? new Uint8Array()), styles: strFromU8(files['word/styles.xml'] ?? new Uint8Array()) };
  };
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  it('builds a .docx in every locale: instructions in English, the request in the person’s language (APP_DOC_INGLES)', async () => {
    const en = docText('en');
    for (const l of LOCALES) {
      const { xml, styles } = await xmlOf({ locale: l.code });
      const u = docText(l.code);
      expect(xml, l.code).toContain(esc(u.part0.heading));
      expect(xml, l.code).toContain(esc(en.partB.heading));
      expect(xml, l.code).toContain(esc(en.partF.heading));
      // Part C, and the texts of the examples, in the person's language
      expect(xml, l.code).toContain(esc(u.partC.headingCreate));
      expect(xml, l.code).toContain(esc(u.example.visit));
      expect(xml, l.code).toContain(esc(localeSync(l.code).m.routes.replace));
      if (u.language !== 'en') expect(xml, l.code).not.toContain(esc(u.partB.heading));
      expect(styles, l.code).toContain('w:val="en-GB"');
    }
  });

  it('editing has the changes to the tasks (C.1) and to the structure (C.2, optional) apart', async () => {
    const t = docText('es_CL');
    const { xml } = await xmlOf({ locale: 'es_CL', mode: 'update', request: 'Mover la mudanza al 14 de marzo', structure: 'Crear la pestaña Trámites' });
    expect(xml).toContain(esc(t.partC.tasksHeading));
    expect(xml).toContain(esc(t.partC.structureHeading));
    expect(xml.indexOf('Mover la mudanza')).toBeLessThan(xml.indexOf('Crear la pestaña Trámites'));
    const empty = (await xmlOf({ locale: 'es_CL', mode: 'update', request: 'Algo', structure: '' })).xml;
    expect(empty).toContain(esc(t.partC.structureEmpty));
    // Creating has one request only
    const create = (await xmlOf({ locale: 'es_CL', mode: 'create' })).xml;
    expect(create).not.toContain(esc(t.partC.tasksHeading));
  });

  it('asks to change only what was asked, multi-step tasks as chained steps, the whole plan, its name and its parts', async () => {
    const { xml } = await xmlOf({ locale: 'es_CL', mode: 'update', request: 'x', stamp: '2026-11-07_14.30', maxSteps: 1_048_576, maxBytes: 67_108_864 });
    expect(xml).toContain('must NOT delete any content of the plan');
    expect(xml).toContain('several steps, one per action, chained with «requires»');
    expect(xml).toContain('Never leave out, shorten or summarize anything');
    expect(xml).toContain('plan.2026-11-07_14.30.yaml');
    expect(xml).toContain('plan.2026-11-07_14.30.part1.yaml');
    expect(xml).toContain(`${YAML_PARTS.splitAt.toLocaleString('en-GB')} steps or more`);
    expect(xml).toContain('1,048,576 steps');
    expect(xml).toContain('67,108,864 bytes');
    expect(xml).toContain('the person writes in Spanish');
  });
});
