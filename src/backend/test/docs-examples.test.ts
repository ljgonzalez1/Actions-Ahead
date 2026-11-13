import { FORMAT_VERSION, LOCALES, PRIORITY_LEVELS, PROGRESS_STATUSES } from '@plan/config';
import { evaluatePlan, type StateMap } from '@plan/core';
import { describeFormatObjects, loadDelivery, loadPlanText, normalizeYamlFileName, normalizeYamlFileNames, ROOT_SPEC, STEP_SPEC } from '@plan/core/file';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildAssistantDocx, exampleYaml, fieldReferenceLines } from '../src/docs/assistant.ts';
import { exampleCases, type ExampleCase, type ExampleVariant } from '../src/docs/examples.ts';
import { concatChunks } from '../src/docs/ooxml.ts';
import { wordsFor } from '../src/docs/text/index.ts';
import { TECH, uidGenerator } from '../src/docs/text/tech.ts';
import { codeBlocks, readDocx, type CodeBlock } from './docx.reader.ts';
import { NOW } from './edge.harness.ts';

/**
 * REQ_DOC_WORD_VALIDATE and REQ_DOC_EXAMPLES: the YAML blocks are EXTRACTED from the generated.docx (as a
 * text extractor reads them) and run through the real importer. A ✓ block must load without errors
 * or warnings, a ✗ block must be refused with the code its label names, a ⚠ block accepted with that
 * warning; an update runs over its BASE block, a part over the other parts of its delivery. The build
 * fails if the Word documents a field or a value the app rejects.
 */

const PLAN_UID = 'Pl4nCatalogTestPl4nCatalogTestPl4nCatalogTestPl4nCatalogTestPl4n';

async function docOf(locale: string, mode: 'create' | 'update' = 'create') {
  const out = await buildAssistantDocx({ mode, locale, request: 'x', yaml: `format: ${FORMAT_VERSION}\nplan:\n  uid: "${PLAN_UID}"\n  title: "T"\nlines: []\n`, planUid: PLAN_UID, today: '2026-11-07', planTitle: 'T', appName: 'Action Plan' });
  return readDocx(concatChunks(out));
}

const LABEL = /^===== BEGIN EXAMPLE (B\.23\.(\d+))\.([a-z]+) · (\S+) · (.+?)(?: · with (.+) of B\.23\.\d+\.a)? =====$/;

interface Outcome {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

function run(files: Array<{ name: string; text: string }>, base: string | null): Outcome & { r: ReturnType<typeof loadDelivery> } {
  const current = base ? loadPlanText(base, { now: NOW }) : null;
  if (current && !current.ok) throw new Error(`the base does not load: ${current.issues.map((i) => i.code).join(', ')}`);
  const r = loadDelivery(files, current?.document ?? null, { now: NOW });
  return { r, ok: r.ok, errors: r.issues.filter((i) => i.severity === 'error' || i.severity === 'fatal').map((i) => i.code), warnings: r.issues.filter((i) => i.severity === 'warning').map((i) => i.code) };
}

function expectVerdict(v: ExampleVariant['verdict'], o: Outcome, where: string): void {
  const got = `ok=${o.ok} errors=[${o.errors.join(', ')}] warnings=[${o.warnings.join(', ')}]`;
  if (v.kind === 'accepted') expect(o.ok && !o.errors.length && !o.warnings.length, `${where}: ${got}`).toBe(true);
  if (v.kind === 'rejected') expect(!o.ok && o.errors.includes(v.code), `${where}: expected ${v.code}, ${got}`).toBe(true);
  if (v.kind === 'warned') expect(o.ok && o.warnings.includes(v.code), `${where}: expected ⚠ ${v.code}, ${got}`).toBe(true);
}

/** The blocks of each case and variant, as extracted from the document */
function blocksByVariant(blocks: readonly CodeBlock[]): Map<string, Array<{ name: string; label: string; with: string[]; text: string }>> {
  const out = new Map<string, Array<{ name: string; label: string; with: string[]; text: string }>>();
  for (const b of blocks) {
    const m = LABEL.exec(b.begin);
    if (!m) continue;
    const key = `${m[1]}.${m[3]}`;
    out.set(key, [...(out.get(key) ?? []), { name: m[4] ?? '', label: m[5] ?? '', with: m[6] ? m[6].split(', ') : [], text: b.text }]);
  }
  return out;
}

const TEXTS = [...new Map(LOCALES.map((l) => [wordsFor(l.code), l.code])).values()];

describe('the examples of the Word load with the real importer, exactly as the document prints them (REQ_DOC_WORD_VALIDATE)', () => {
  it.each(TEXTS)('%s: every block of B.23 has the verdict its label says', async (locale) => {
    const d = await docOf(locale);
    const byVariant = blocksByVariant(codeBlocks(d.paras));
    const cases = exampleCases(wordsFor(locale).catalog);
    let checked = 0;
    cases.forEach((c: ExampleCase, i) => {
      const n = `B.23.${i + 1}`;
      const base = byVariant.get(`${n}.base`)?.[0]?.text ?? null;
      if (c.base) expect(base, `${n} base`).toBe(c.base);
      const accepted = new Map<string, string>();
      for (const v of c.variants) {
        const printed = byVariant.get(`${n}.${v.id}`) ?? [];
        expect(printed.length, `${n}.${v.id} is in the document`).toBeGreaterThan(0);
        if (v.verdict.kind === 'names') {
          checkNames(printed[0]?.text ?? '');
          checked++;
          continue;
        }
        // What the document prints is exactly the fixture (escaping and line breaks survive the round trip)
        const files = v.files.length ? printed.map((p) => ({ name: p.name, text: p.text })) : [];
        expect(files.map((f) => f.text)).toEqual(v.files.map((f) => f.yaml));
        expect(printed[0]?.label.startsWith(v.verdict.kind === 'accepted' ? '✓ ACCEPTED' : v.verdict.kind === 'warned' ? `⚠ WARNED (${v.verdict.code})` : `✗ REJECTED (${v.verdict.code})`)).toBe(true);
        const delivery = [...(v.with ?? []).map((name) => ({ name, text: accepted.get(name) ?? '' })), ...files];
        expectVerdict(v.verdict, run(delivery, base), `${locale} ${n}.${v.id} ${c.key}`);
        if (v.verdict.kind === 'accepted') for (const f of files) accepted.set(f.name, f.text);
        checked++;
      }
    });
    expect(checked).toBeGreaterThanOrEqual(50);
  });

  it('there are at least two examples of every case, a ✓ and a ✗ for every new feature (REQ_DOC_EXAMPLES)', () => {
    const cases = exampleCases(wordsFor('es_CL').catalog);
    const keys = cases.map((c) => c.key);
    for (const k of ['minimal', 'dates', 'business-days', 'recurrence', 'retry', 'states', 'cancel', 'waits', 'quantity', 'money', 'decisions', 'groups', 'blocks', 'exclusive', 'priorities', 'identity', 'deduce', 'parts', 'names', 'references'])
      expect(keys).toContain(k);
    for (const c of cases) {
      if (c.key === 'names') continue;
      expect(c.variants.length, c.key).toBeGreaterThanOrEqual(2);
      if (c.key !== 'deduce')
        expect(
          c.variants.some((v) => v.verdict.kind !== 'accepted'),
          c.key,
        ).toBe(true);
    }
  });

  it('the update example keeps the uids and everything out of its scope (REQ_UID_TAKEN, REQ_UPDATE_NO_DELETE)', () => {
    const c = exampleCases(wordsFor('es_CL').catalog).find((x) => x.key === 'identity');
    const v = c?.variants[0];
    if (!c?.base || !v) throw new Error('no identity case');
    const before = loadPlanText(c.base, { now: NOW }).document;
    const o = run([{ name: 'tasks.yaml', text: v.files[0]?.yaml ?? '' }], c.base);
    expect(o.ok).toBe(true);
    const after = o.r.document;
    if (!before || !after) throw new Error('not loaded');
    const steps = (doc: typeof before) => new Map(doc.lines.flatMap((l) => l.steps.map((s) => [s.uid, { line: l.id, id: s.id, title: s.title, state: s.state }])));
    const a = steps(before);
    const b = steps(after);
    // Out of scope: identical, uid by uid
    for (const id of ['PAP_GATHER', 'PAP_DONE', 'HOME_SHRED']) {
      const uid = [...a].find(([, s]) => s.id === id)?.[0] ?? '';
      expect(b.get(uid), id).toEqual(a.get(uid));
    }
    // Renamed and moved keep their uids; the new one has a uid that was not occupied; the deleted one is gone
    const update = o.r.update;
    expect(update?.changed.map((x) => x.id)).toContain('PAP_FILE');
    expect(update?.moved.map((x) => x.id)).toEqual(['PAP_SORT']);
    expect(update?.created.map((x) => x.id)).toEqual(['PAP_SCAN']);
    expect(update?.deleted.map((x) => x.id)).toEqual(['PAP_OLD']);
    const scan = update?.created[0]?.uid ?? '';
    expect(a.has(scan)).toBe(false);
    expect(after.plan.uid).toBe(before.plan.uid);
  });

  it('five business days after a Friday with a holiday: the dates the document states are the ones the app computes', () => {
    const c = exampleCases(wordsFor('en_US').catalog).find((x) => x.key === 'business-days');
    const text = c?.variants[1]?.files[0]?.yaml ?? '';
    const pickDate = (yaml: string, doneAt: string | null) => {
      const r = loadPlanText(yaml, { now: NOW });
      if (!r.plan) throw new Error('not loaded');
      const state = (doneAt ? { PAP_SUBMIT: { checked: true, doneAt } } : {}) as StateMap;
      const s = evaluatePlan(r.plan, state, NOW).nodes['PAP_PICK']?.timing.scheduled;
      return s ? new Date(s.date).toLocaleDateString('en-CA') : null;
    };
    expect(pickDate(text, '2026-10-30T12:00')).toBe('2026-11-09');
    // Corrected to Thursday: recalculated
    expect(pickDate(text, '2026-10-29T12:00')).toBe('2026-11-06');
    // Pending while the anchor is not done
    expect(pickDate(c?.variants[0]?.files[0]?.yaml ?? '', null)).toBeNull();
    expect(c?.text.join(' ')).toContain('2026-11-09');
    expect(c?.text.join(' ')).toContain('2026-11-06');
  });

  it.each(TEXTS)('%s: the complete example of B.22 and the fragments of B.24 printed in the document are the ones the tests load', async (locale) => {
    const d = await docOf(locale);
    const blocks = codeBlocks(d.paras);
    const complete = blocks.find((b) => b.begin === `===== BEGIN ${TECH.partB.exampleLabel} =====`)?.text ?? '';
    expect(`${complete}\n`).toBe(exampleYaml(wordsFor(locale).example));
    const r = loadPlanText(complete, { now: NOW });
    expect(r.ok && r.issues.every((i) => i.severity === 'info')).toBe(true);
    expect(blocks.filter((b) => / B\.24\.\d+ ✓ RIGHT /.test(b.begin)).length).toBe(22);
  });

  it('every pair of B.1 is what the app does: the left side is rejected, the right side accepted', () => {
    const plan = (opts: { root?: string; line?: string; x?: string; xName?: boolean }) =>
      [
        `format: ${FORMAT_VERSION}`,
        ...(opts.root ? [opts.root] : []),
        'plan:',
        '  title: "T"',
        'lines:',
        '  - id: LIN',
        '    name: "L"',
        '    goal: LIN_A',
        ...(opts.line ? [`    ${opts.line}`] : []),
        '    steps:',
        '      - id: LIN_A',
        '        title: "A"',
        '      - id: LIN_B',
        '        title: "B"',
        '      - id: LIN_X',
        `        ${opts.xName ? 'name' : 'title'}: "X"`,
        ...(opts.x ? [`        ${opts.x.replace(/\bA\b/g, 'LIN_A').replace(/\bB\b/g, 'LIN_B')}`] : []),
      ].join('\n');
    const onStep = (row: string) => {
      if (row.startsWith('mode:')) return plan({ root: row });
      if (row.startsWith('archived:')) return plan({ line: row });
      if (row.startsWith('name:')) return plan({ xName: true });
      if (row.startsWith('title:')) return plan({});
      return plan({ x: row });
    };
    for (const [wrong, right] of TECH.partB.english.pairs) {
      const bad = loadPlanText(onStep(wrong), { now: NOW });
      expect(bad.ok, `✗ ${wrong}`).toBe(false);
      const good = loadPlanText(onStep(right), { now: NOW });
      expect(good.ok, `✓ ${right}: ${good.issues.map((i) => i.code).join(', ')}`).toBe(true);
    }
  });

  it('every «key: value» the instructions quote uses a value the app accepts', () => {
    const doc = TECH as unknown;
    const sample = {
      create: false,
      code: 'CODE',
      file: 'plan.yaml',
      base: 'plan',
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
        yamlBytes: '64 MiB',
        parts: 256,
        icons: 'house',
        priorities: PRIORITY_LEVELS.join(', '),
        statuses: PROGRESS_STATUSES.join(', '),
      },
    };
    const all: string[] = [];
    const walk = (v: unknown, path: string): void => {
      if (typeof v === 'string') {
        if (!path.includes('english.pairs')) all.push(v);
      } else if (typeof v === 'function') walk((v as (a: unknown) => unknown)(sample), path);
      else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
    };
    walk(doc, 'TECH');
    walk(TECH.partB.procedure({ ...sample, create: true }), 'create');
    const enums = new Map<string, Set<string>>();
    for (const o of describeFormatObjects()) for (const f of o.fields) if (/^`[^`]+`(, `[^`]+`)*$/.test(f.values)) enums.set(f.key, new Set([...(enums.get(f.key) ?? []), ...f.values.split(', ').map((x) => x.replace(/`/g, ''))]));
    enums.set('state', new Set(PROGRESS_STATUSES));
    const problems: string[] = [];
    for (const text of all)
      for (const m of text.matchAll(/«(\w+): (\w+)»/g)) {
        const [, key = '', value = ''] = m;
        const allowed = enums.get(key);
        if (allowed && !allowed.has(value)) problems.push(`«${key}: ${value}» in «${text.slice(0, 80)}…»`);
      }
    expect(problems).toEqual([]);
    expect(enums.get('priority')).toEqual(new Set(PRIORITY_LEVELS));
  });

  it('the field reference of B.25 is the specification the importer runs (REQ_DOC_SCHEMA)', async () => {
    const lines = fieldReferenceLines();
    const d = await docOf('es_CL');
    for (const l of lines) expect(d.text).toContain(l);
    // Every key of a step and of the root (except the owner-only «private») is documented
    for (const k of Object.keys(STEP_SPEC.fields))
      expect(
        lines.some((l) => l.startsWith(`- ${k}: `)),
        k,
      ).toBe(true);
    for (const k of Object.keys(ROOT_SPEC.fields).filter((x) => x !== 'private'))
      expect(
        lines.some((l) => l.startsWith(`- ${k}: `)),
        k,
      ).toBe(true);
    expect(lines.some((l) => l.startsWith('- private:'))).toBe(false);
    expect(lines.find((l) => l.startsWith('- priority: '))).toContain('very_high, high, normal, low');
  });
});

function checkNames(text: string): void {
  for (const row of text.split('\n')) {
    const [names = '', verdict = ''] = row.split(/\s{2,}/);
    if (names.includes(' + ')) {
      const r = normalizeYamlFileNames(names.split(' + '));
      expect(r.ok, row).toBe(false);
      continue;
    }
    const r = normalizeYamlFileName(names);
    if (verdict.startsWith('✓')) {
      expect(r.ok, row).toBe(true);
      const as = /accepted as (\S+)/.exec(verdict)?.[1];
      if (as && r.ok) expect(r.name).toBe(as);
    } else expect(r.ok, row).toBe(false);
  }
}

describe('the uid generator of B.6 (REQ_UID_GENERATE)', () => {
  const code = uidGenerator(64);

  it('uses secrets.choice over string.ascii_letters + string.digits, 64 characters, the occupied set and a retry', () => {
    expect(code).toContain('import secrets');
    expect(code).toContain('ALPHABET = string.ascii_letters + string.digits');
    expect(code).toContain('choice=secrets.choice');
    expect(code).toContain('UID_LENGTH = 64');
    expect(code).toContain('candidate not in occupied');
    expect(code).toContain('occupied.add(candidate)');
    expect(code).toContain('^[A-Za-z0-9]{64}$');
  });

  const python = (() => {
    try {
      execFileSync('python3', ['--version'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();

  it.skipIf(!python)('runs: reads the occupied uids of Part D, retries after a collision and never repeats one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'uidgen-'));
    try {
      writeFileSync(join(dir, 'uids.py'), code);
      const occupied = 'Pl4nOccupiedPl4nOccupiedPl4nOccupiedPl4nOccupiedPl4nOccupiedPl4n';
      writeFileSync(join(dir, 'current.yaml'), `format: ${FORMAT_VERSION}\nplan:\n  uid: "${occupied}"\n`);
      const out = execFileSync('python3', ['-I', 'uids.py'], { cwd: dir, encoding: 'utf8' }).trim().split('\n');
      expect(out[0]).toBe('1 occupied uids');
      expect(out[1]).toBe('collision: trying again');
      expect(out[2]).toBe(`after the retry: ${'B'.repeat(64)}`);
      const fresh = out.slice(3);
      expect(fresh).toHaveLength(3);
      for (const u of fresh) expect(u).toMatch(/^[A-Za-z0-9]{64}$/);
      expect(new Set([...fresh, occupied, 'A'.repeat(64), 'B'.repeat(64)]).size).toBe(6);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
