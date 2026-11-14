import { YAML_PARTS } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { loadPlanParts, loadPlanText, orderParts } from '../src/file/index.ts';
import { partYaml } from './partFixture.ts';

/** APP_YAML_NOMBRES, APP_YAML_COMBINAR, APP_YAML_VALIDAR: plans delivered in several files */

const NOW = new Date(2026, 10, 7, 12, 0);
const names = (list: string[]) => list.map((name) => ({ name }));
const order = (list: string[]) => {
  const r = orderParts(names(list));
  return r.ok ? r.files.map((f) => f.name) : r.problem;
};

describe('names of the files of a plan', () => {
  it('one file can have any YAML name, with or without «.part1»', () => {
    expect(order(['mi plan.yaml'])).toEqual(['mi plan.yaml']);
    expect(order(['Plan.YML'])).toEqual(['Plan.YML']);
    expect(order(['plan.part1.yaml'])).toEqual(['plan.part1.yaml']);
  });

  it('only .yaml and .yml are accepted (any case), alone or in parts', () => {
    expect(order(['plan.txt'])).toEqual({ code: 'upload-extension', params: { name: 'plan.txt' } });
    expect(order(['plan.yaml.json'])).toMatchObject({ code: 'upload-extension' });
    expect(order(['plan.part1.yaml', 'plan.part2.json'])).toEqual({ code: 'upload-extension', params: { name: 'plan.part2.json' } });
    expect(order(['plan.part1.YAML', 'plan.part2.Yml'])).toEqual(['plan.part1.YAML', 'plan.part2.Yml']);
  });

  it('parts go in the order of their number, not the alphabetical one nor the one chosen', () => {
    const list = Array.from({ length: 12 }, (_, i) => `plan.part${i + 1}.${i % 2 ? 'yml' : 'yaml'}`);
    const shuffled = [...list].sort().reverse();
    expect(order(shuffled)).toEqual(list);
    expect(order(['PLAN.part2.yml', 'plan.PART1.yaml'])).toEqual(['plan.PART1.yaml', 'PLAN.part2.yml']);
  });

  it('several files must be parts of the same name, from part 1, without gaps or repeats', () => {
    expect(order(['plan.part1.yaml', 'otro.part2.yaml'])).toEqual({ code: 'upload-names', params: { name: 'otro.part2.yaml', base: 'plan' } });
    expect(order(['plan.part1.yaml', 'plan.yaml'])).toEqual({ code: 'upload-names', params: { name: 'plan.yaml', base: 'plan' } });
    expect(order(['plan.part2.yaml', 'plan.part3.yaml'])).toEqual({ code: 'upload-parts', params: { missing: '1' } });
    expect(order(['plan.part1.yaml', 'plan.part2.yaml', 'plan.part2.yml'])).toEqual({ code: 'upload-parts', params: { duplicate: '2' } });
    expect(order(['plan.part1.yaml', 'plan.part3.yaml', 'plan.part7.yaml'])).toEqual({ code: 'upload-parts', params: { missing: '2, 4–6' } });
    expect(order(['plan.part3.yaml'])).toEqual({ code: 'upload-parts', params: { missing: '1, 2' } });
    expect(order(['plan.part0.yaml', 'plan.part1.yaml'])).toMatchObject({ code: 'upload-parts' });
  });

  it('at most YAML_PARTS.max files', () => {
    const many = Array.from({ length: YAML_PARTS.max + 1 }, (_, i) => `p.part${i + 1}.yaml`);
    expect(order(many)).toMatchObject({ code: 'upload-parts', params: { max: YAML_PARTS.max } });
    expect(Array.isArray(order(many.slice(0, YAML_PARTS.max)))).toBe(true);
  });
});

const UID = 'plnpartsxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'.slice(0, 64);
const head = (extra = '') => `format: 8\nplan:\n  uid: ${UID}\n  title: Mudanza\n  start: 2026-11-01\n${extra}`;

const PART1 = `${head()}tabs:
  - { id: CASA, name: Casa }
lines:
  - id: CAJ
    name: Cajas
    tabs: [CASA]
    steps:
      - { id: CAJ1, title: Comprar cajas }
      - { id: CAJ2, title: Embalar la cocina, requires: CAJ1 }
`;
// The line CAJ goes on in part 2, and a step of another line requires one of part 1
const PART2 = `${head()}lines:
  - id: CAJ
    name: Cajas
    steps:
      - { id: CAJ3, title: Embalar los libros, requires: CAJ2 }
  - id: FLE
    name: Flete
    steps:
      - { id: FLE1, title: Contratar el flete, requires: CAJ3 }
`;
const PART3 = `${head()}lines:
  - id: LLA
    name: Llaves
    goal: LLA1
    steps:
      - { id: LLA1, type: milestone, title: Entregar las llaves, requires: [FLE1, CAJ3] }
`;
const SINGLE = `${head()}tabs:
  - { id: CASA, name: Casa }
lines:
  - id: CAJ
    name: Cajas
    tabs: [CASA]
    steps:
      - { id: CAJ1, title: Comprar cajas }
      - { id: CAJ2, title: Embalar la cocina, requires: CAJ1 }
      - { id: CAJ3, title: Embalar los libros, requires: CAJ2 }
  - id: FLE
    name: Flete
    steps:
      - { id: FLE1, title: Contratar el flete, requires: CAJ3 }
  - id: LLA
    name: Llaves
    goal: LLA1
    steps:
      - { id: LLA1, type: milestone, title: Entregar las llaves, requires: [FLE1, CAJ3] }
`;

const parts = (...texts: string[]) => texts.map((body, i) => ({
  name: `plan.part${i + 1}.yaml`,
  text: partYaml(body, /^  uid: (\S+)/m.exec(body)?.[1] ?? UID, 'plan', i + 1, texts.length, body.match(/^      - /gm)?.length ?? 0),
}));
const blocking = (r: { issues: Array<{ severity: string }> }) => r.issues.filter((i) => i.severity === 'error' || i.severity === 'fatal');

describe('combining the parts', () => {
  it('joins lines split between files, keeps references between parts, and equals the single file', () => {
    const r = loadPlanParts(parts(PART1, PART2, PART3), null, { now: NOW });
    expect(blocking(r)).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.files).toEqual(['plan.part1.yaml', 'plan.part2.yaml', 'plan.part3.yaml']);
    const one = loadPlanText(SINGLE, { now: NOW });
    expect(one.ok).toBe(true);
    const ids = (x: typeof one) => x.definition?.tasks.map((t) => t.id).sort();
    expect(ids(r)).toEqual(ids(one));
    expect(r.document?.lines.map((l) => [l.id, l.steps.map((s) => s.id)])).toEqual([
      ['CAJ', ['CAJ1', 'CAJ2', 'CAJ3']],
      ['FLE', ['FLE1']],
      ['LLA', ['LLA1']],
    ]);
    expect(r.definition?.tabs.map((t) => t.id)).toEqual(['CASA']);
  });

  it('a different plan in a part is a conflict that names both files', () => {
    const other = PART2.replace(`uid: ${UID}`, `uid: ${'z'.repeat(64)}`);
    const r = loadPlanParts(parts(PART1, other, PART3), null, { now: NOW });
    expect(r.ok).toBe(false);
    const c = r.issues.find((i) => i.code === 'part-conflict');
    expect(c).toMatchObject({ severity: 'error', file: 'plan.part2.yaml', params: { what: 'plan.uid', file: 'plan.part2.yaml', other: 'plan.part1.yaml' } });
    expect(c?.line).toBe(4);
  });

  it('a split line whose data disagree, or a step written twice, is reported, not settled', () => {
    const renamed = PART2.replace('    name: Cajas', '    name: Cajones');
    const r = loadPlanParts(parts(PART1, renamed, PART3), null, { now: NOW });
    expect(r.issues.find((i) => i.code === 'part-conflict')).toMatchObject({ file: 'plan.part2.yaml', params: { what: 'line CAJ.name', value: 'Cajones', expected: 'Cajas' } });
    const twice = PART2.replace('CAJ3, title: Embalar los libros, requires: CAJ2', 'CAJ2, title: Otra vez');
    const r2 = loadPlanParts(parts(PART1, twice, PART3.replace(/CAJ3/g, 'CAJ2')), null, { now: NOW });
    expect(r2.ok).toBe(false);
    expect(r2.issues.find((i) => i.code === 'part-duplicate')).toMatchObject({ file: 'plan.part2.yaml', params: { what: 'CAJ.CAJ2', other: 'plan.part1.yaml' } });
  });

  it('problems point to their file, line and column (syntax and validation)', () => {
    const broken = PART2.replace('    name: Flete', '    name: [Flete');
    const r = loadPlanParts(parts(PART1, broken, PART3), null, { now: NOW });
    expect(r.ok).toBe(false);
    const syntax = r.issues.find((i) => i.code === 'yaml-syntax');
    expect(syntax?.file).toBe('plan.part2.yaml');
    expect(syntax?.line).toBeGreaterThan(5);
    const unknown = PART3.replace('requires: [FLE1, CAJ3]', 'requires: [FLE1, NOPE]');
    const r2 = loadPlanParts(parts(PART1, PART2, unknown), null, { now: NOW });
    const ref = r2.issues.find((i) => i.code === 'ref-unknown');
    expect(ref).toMatchObject({ file: 'plan.part3.yaml', line: 12 });
  });

  it('rejects missing final parts, truncated content, wrong names and mixed deliveries', () => {
    const [first, second] = parts(PART1, PART2);
    if (!first || !second) throw new Error('Fixture requires two parts');
    const invalid = (files: typeof first[], field: string) => {
      const result = loadPlanParts(files, null, { now: NOW });
      expect(result.ok).toBe(false);
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'value-not-allowed', params: expect.objectContaining({ field }) }));
    };
    invalid([first], 'part.total');
    invalid([first, { ...second, text: second.text.split('end_part:')[0]! }], 'end_part');
    invalid([first, { ...second, text: second.text.replace(/^      - .*CAJ3, title.*\n/m, '') }], 'part.declarations');
    invalid([first, { ...second, text: second.text.replace('"index":2', '"index":1') }], 'end_part');
    const foreign = { ...second, text: second.text.replaceAll('test-yaml-delivery', 'different-delivery') };
    const result = loadPlanParts([first, foreign], null, { now: NOW });
    expect(result.ok).toBe(false);
    expect(result.issues).toContainEqual(expect.objectContaining({ code: 'part-conflict', file: second.name, line: 2 }));
    expect(loadPlanParts([{ ...first, name: 'PLAN.part1.YAML.txt' }, second], null, { now: NOW }).ok).toBe(true);
  });

  it('the limit of steps applies to the combined plan', () => {
    const r = loadPlanParts(parts(PART1, PART2, PART3), null, { now: NOW, maxSteps: 4 });
    expect(r.ok).toBe(false);
    expect(r.issues.find((i) => i.code === 'limit-exceeded')?.params).toMatchObject({ what: 'steps', count: 5, max: 4 });
  });

  it('preserves explicit line removals in equivalent single-file and multipart updates', () => {
    const current = loadPlanText(SINGLE, { now: NOW });
    expect(current.ok).toBe(true);
    const extra = `lines:
  - id: NUE
    name: Nueva línea
    steps:
      - { id: NUE1, title: Preparar inventario }
`;
    const removal = `format: 8
mode: lines
remove_lines: [FLE, LLA]
`;
    const opts = { now: NOW, previous: current.definition };
    const single = loadPlanParts([{ name: 'plan.yaml', text: removal + extra }], current.document, opts);
    const multipart = loadPlanParts(parts(`format: 8
mode: lines
remove_lines: [FLE]
`, `format: 8
mode: lines
remove_lines: [LLA]
${extra}`), current.document, opts);

    for (const result of [single, multipart]) {
      expect(result.ok).toBe(true);
      expect(result.mode).toBe('lines');
      expect(result.removeLines).toEqual(['FLE', 'LLA']);
      expect(result.merge).toEqual({ replaced: [], added: ['Nueva línea'], removed: ['Flete', 'Llaves'] });
      expect(result.document?.lines.map((line) => line.id)).toEqual(['CAJ', 'NUE']);
      expect(result.document?.lines[0]?.uid).toBe(current.document?.lines[0]?.uid);
    }
    expect(multipart.definition?.tasks.map((step) => step.id)).toEqual(single.definition?.tasks.map((step) => step.id));
  });

  it('one file works exactly as before', () => {
    const r = loadPlanParts([{ name: 'cualquiera.yml', text: SINGLE }], null, { now: NOW });
    expect(r.ok).toBe(true);
    expect(r.issues.every((i) => i.file === undefined)).toBe(true);
  });
});
