import { FORMAT_VERSION, YAML_PARTS } from '@plan/config';
import { describe, expect, it } from 'vitest';
import { loadPlanParts, loadPlanText, orderParts, renderYamlPart, splitPlanIntoParts } from '../src/file/index.ts';

/** REQ_YAML_NAMES, REQ_YAML_MERGE, REQ_YAML_VALIDATE: plans delivered in several files */

const NOW = new Date(2026, 10, 7, 12, 0);
const names = (list: string[]) => list.map((name) => ({ name }));
const order = (list: string[]) => {
  const r = orderParts(names(list));
  return r.ok ? r.files.map((f) => f.name) : r.problem;
};

describe('names of the files of a plan', () => {
  it('one file can have any YAML name, with or without «.part1»', () => {
    expect(order(['my plan.yaml'])).toEqual(['my plan.yaml']);
    expect(order(['Plan.YML'])).toEqual(['Plan.YML']);
    expect(order(['plan.part1.yaml'])).toEqual(['plan.part1.yaml']);
  });

  it('only .yaml and .yml are named (any case), alone or in parts; plain text counts as YAML', () => {
    expect(order(['plan.txt'])).toEqual(['plan.txt']);
    expect(order(['plan.docx'])).toEqual({ code: 'upload-extension', params: { name: 'plan.docx' } });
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
const DELIVERY = 'entrega0000000000000001';
const head = (extra = '') => `format: ${FORMAT_VERSION}\nplan:\n  uid: ${UID}\n  title: Moving\n  start: 2026-11-01\n${extra}`;
/** REQ_YAML_PARTS_FORMAT: every part gets its header (after format) and its footer (the last key), counting its steps */
const envelope = (text: string, index: number, total = 3): string => {
  const steps = (text.match(/^ {6}- \{ id:/gm) ?? []).length;
  return `${text.replace(`format: ${FORMAT_VERSION}\n`, `format: ${FORMAT_VERSION}\npart: { plan: ${UID}, delivery: ${DELIVERY}, name: plan, index: ${index}, total: ${total} }\n`)}end: { delivery: ${DELIVERY}, index: ${index}, total: ${total}, steps: ${steps} }\n`;
};

const PART1 = `${head()}tabs:
  - { id: HOUSE, name: House }
lines:
  - id: CAJ
    name: Boxes
    tabs: [HOUSE]
    steps:
      - { id: CAJ1, title: Buy boxes }
      - { id: CAJ2, title: Pack the kitchen, requires: CAJ1 }
`;
// The line CAJ goes on in part 2, and a step of another line requires one of part 1
const PART2 = `${head()}lines:
  - id: CAJ
    name: Boxes
    steps:
      - { id: CAJ3, title: Pack the books, requires: CAJ2 }
  - id: FLE
    name: Movers
    steps:
      - { id: FLE1, title: Hire the movers, requires: CAJ3 }
`;
const PART3 = `${head()}lines:
  - id: LLA
    name: Keys
    goal: LLA1
    steps:
      - { id: LLA1, type: milestone, title: Hand over the keys, requires: [FLE1, CAJ3] }
`;
const SINGLE = `${head()}tabs:
  - { id: HOUSE, name: House }
lines:
  - id: CAJ
    name: Boxes
    tabs: [HOUSE]
    steps:
      - { id: CAJ1, title: Buy boxes }
      - { id: CAJ2, title: Pack the kitchen, requires: CAJ1 }
      - { id: CAJ3, title: Pack the books, requires: CAJ2 }
  - id: FLE
    name: Movers
    steps:
      - { id: FLE1, title: Hire the movers, requires: CAJ3 }
  - id: LLA
    name: Keys
    goal: LLA1
    steps:
      - { id: LLA1, type: milestone, title: Hand over the keys, requires: [FLE1, CAJ3] }
`;

const parts = (...texts: string[]) => texts.map((text, i) => ({ name: `plan.part${i + 1}.yaml`, text: envelope(text, i + 1, texts.length) }));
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
    expect(r.definition?.tabs.map((t) => t.id)).toEqual(['HOUSE']);
  });

  it('a part of another plan is refused, naming the file and the line (REQ_YAML_PARTS_IMPORT)', () => {
    const other = PART2.replace(`uid: ${UID}`, `uid: ${'z'.repeat(64)}`);
    const r = loadPlanParts(parts(PART1, other, PART3), null, { now: NOW });
    expect(r.ok).toBe(false);
    const c = r.issues.find((i) => i.code === 'part-foreign');
    expect(c).toMatchObject({ severity: 'error', file: 'plan.part2.yaml', params: { field: 'plan', file: 'plan.part2.yaml' } });
    expect(c?.line).toBe(4);
  });

  it('a split line whose data disagree, or a step written twice, is reported, not settled', () => {
    const renamed = PART2.replace('    name: Boxes', '    name: Drawers');
    const r = loadPlanParts(parts(PART1, renamed, PART3), null, { now: NOW });
    expect(r.issues.find((i) => i.code === 'part-conflict')).toMatchObject({ file: 'plan.part2.yaml', params: { what: 'line CAJ.name', value: 'Drawers', expected: 'Boxes' } });
    const twice = PART2.replace('CAJ3, title: Pack the books, requires: CAJ2', 'CAJ2, title: Again');
    const r2 = loadPlanParts(parts(PART1, twice, PART3.replace(/CAJ3/g, 'CAJ2')), null, { now: NOW });
    expect(r2.ok).toBe(false);
    expect(r2.issues.find((i) => i.code === 'part-duplicate')).toMatchObject({ file: 'plan.part2.yaml', params: { what: 'CAJ.CAJ2', other: 'plan.part1.yaml' } });
  });

  it('problems point to their file, line and column (syntax and validation)', () => {
    const broken = PART2.replace('    name: Movers', '    name: [Movers');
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

  it('the limit of nodes applies to the combined plan, and the limit per file to every part', () => {
    const r = loadPlanParts(parts(PART1, PART2, PART3), null, { now: NOW, maxSteps: 4 });
    expect(r.ok).toBe(false);
    expect(r.issues.find((i) => i.code === 'plan-nodes-exceeded')?.params).toMatchObject({ count: 5, max: 4 });
    const perFile = loadPlanParts(parts(PART1, PART2, PART3), null, { now: NOW, maxNodesPerFile: 1 });
    expect(perFile.issues.filter((i) => i.code === 'file-nodes-exceeded').map((i) => i.file)).toEqual(['plan.part1.yaml', 'plan.part2.yaml']);
  });

  it('one file works exactly as before', () => {
    const r = loadPlanParts([{ name: 'cualquiera.yml', text: SINGLE }], null, { now: NOW });
    expect(r.ok).toBe(true);
    expect(r.issues.every((i) => i.file === undefined)).toBe(true);
  });
});

describe('header and footer of every part (REQ_YAML_PARTS_FORMAT, REQ_YAML_PARTS_IMPORT)', () => {
  const three = () => parts(PART1, PART2, PART3);
  const codesOf = (r: ReturnType<typeof loadPlanParts>) => r.issues.filter((i) => i.severity === 'error' || i.severity === 'fatal').map((i) => `${i.code}@${i.file ?? ''}`);

  it('every part is a valid YAML on its own, and the order comes from the internal index, not the names', () => {
    for (const p of three()) expect(loadPlanText(p.text, { now: NOW }).issues.some((i) => i.code === 'yaml-syntax')).toBe(false);
    const shuffled = three().reverse();
    const r = loadPlanParts(shuffled, null, { now: NOW });
    expect(r.ok).toBe(true);
    expect(r.files).toEqual(['plan.part1.yaml', 'plan.part2.yaml', 'plan.part3.yaml']);
    expect(r.delivery).toEqual({ plan: UID, delivery: DELIVERY, name: 'plan', total: 3 });
  });

  it('a part without its footer (cut) is refused: the footer must be the last key', () => {
    const p = three();
    p[1] = { ...p[1]!, text: p[1]!.text.replace(/end: .*\n$/, '') };
    expect(codesOf(loadPlanParts(p, null, { now: NOW }))).toEqual(['part-footer-missing@plan.part2.yaml']);
    const moved = three();
    const t = moved[2]!.text;
    const footer = /end: .*\n$/.exec(t)![0];
    moved[2] = { ...moved[2]!, text: t.replace(footer, '').replace('lines:', `${footer}lines:`) };
    expect(codesOf(loadPlanParts(moved, null, { now: NOW }))).toEqual(['part-footer-missing@plan.part3.yaml']);
  });

  it('a part cut between whole steps (the counts of its footer do not match) is refused', () => {
    const p = three();
    p[0] = { ...p[0]!, text: p[0]!.text.replace('      - { id: CAJ2, title: Pack the kitchen, requires: CAJ1 }\n', '') };
    const r = loadPlanParts(p, null, { now: NOW });
    expect(r.issues.find((i) => i.code === 'part-count-mismatch')).toMatchObject({ file: 'plan.part1.yaml', params: { what: 'steps', declared: 2, found: 1 } });
  });

  it('missing, repeated, foreign-delivery, mixed-version and misnamed parts are refused before anything is applied', () => {
    expect(codesOf(loadPlanParts(three().slice(0, 2), null, { now: NOW }))).toContain('part-missing@plan.part1.yaml');
    const rep = three();
    rep[2] = { name: 'plan.part3.yaml', text: rep[1]!.text };
    expect(codesOf(loadPlanParts(rep, null, { now: NOW }))).toEqual(expect.arrayContaining(['part-name-mismatch@plan.part3.yaml', 'part-repeated@plan.part3.yaml']));
    const foreign = three();
    foreign[1] = { ...foreign[1]!, text: foreign[1]!.text.replaceAll(DELIVERY, 'otraentrega00000000000002') };
    expect(codesOf(loadPlanParts(foreign, null, { now: NOW }))).toEqual(['part-foreign@plan.part2.yaml']);
    const mixed = three();
    mixed[2] = { ...mixed[2]!, text: mixed[2]!.text.replace(`format: ${FORMAT_VERSION}`, 'format: 1') };
    expect(codesOf(loadPlanParts(mixed, null, { now: NOW }))).toContain('part-version-mixed@plan.part3.yaml');
    const misnamed = three();
    misnamed[0] = { ...misnamed[0]!, name: 'otro.part1.yaml' };
    expect(codesOf(loadPlanParts(misnamed, null, { now: NOW }))).toContain('part-name-mismatch@otro.part1.yaml');
  });

  it(`several files without headers are refused (a ${FORMAT_VERSION} delivery in parts always has them)`, () => {
    const r = loadPlanParts(
      [PART1, PART2].map((text, i) => ({ name: `plan.part${i + 1}.yaml`, text })),
      null,
      { now: NOW },
    );
    expect(codesOf(r)).toEqual(['part-header-missing@plan.part1.yaml', 'part-header-missing@plan.part2.yaml']);
    const issue = r.issues.find((i) => i.code === 'part-header-missing');
    expect(issue?.params['file']).toBe('plan.part1.yaml');
  });

  it('accepts .yaml.txt names (only the last .txt is removed) and shows the normalized names (REQ_YAML_TXT)', () => {
    const p = three().map((x, i) => (i === 1 ? { ...x, name: 'plan.part2.YAML.TXT' } : x));
    const r = loadPlanParts(p, null, { now: NOW });
    expect(r.ok).toBe(true);
    expect(r.files).toEqual(['plan.part1.yaml', 'plan.part2.YAML', 'plan.part3.yaml']);
    expect(orderParts([{ name: 'tasks.yaml' }, { name: 'TASKS.yaml.txt' }])).toEqual({ ok: false, problem: { code: 'upload-name-collision', params: { name: 'TASKS.yaml.txt', other: 'tasks.yaml' } } });
    expect(orderParts([{ name: 'notes.txt' }])).toMatchObject({ ok: true });
    expect(orderParts([{ name: 'notes.md' }])).toMatchObject({ ok: false, problem: { code: 'upload-extension' } });
    expect(orderParts([{ name: 'plan.part1.yaml.txt' }, { name: 'plan.part2.yml' }])).toMatchObject({ ok: true });
  });

  it('small parts are fine even when the plan fits in one file, and give the same preview as the single file', () => {
    const r = loadPlanParts(three(), null, { now: NOW });
    const one = loadPlanText(SINGLE, { now: NOW });
    // (the test files have no uids: they are generated, so they are left out of the comparison)
    const strip = (x: unknown) => JSON.parse(JSON.stringify(x, (k, v) => (k === 'uid' ? undefined : v)));
    expect(strip(r.document?.lines)).toEqual(strip(one.document?.lines));
    expect(r.definition?.tasks.map((t) => [t.id, t.req])).toEqual(one.definition?.tasks.map((t) => [t.id, t.req]));
  });

  it('splitPlanIntoParts cuts by whole steps, continues a line by uid, and joins back to the same plan', () => {
    const one = loadPlanText(SINGLE, { now: NOW });
    const docObj = one.document as unknown as Record<string, unknown>;
    const split = splitPlanIntoParts(docObj, { name: 'mudanza', delivery: DELIVERY, maxNodesPerPart: 2 });
    expect(split.map((p) => (p['end'] as { steps: number }).steps)).toEqual([2, 2, 1]);
    // The line CAJ continues in part 2 with the same uid
    const lineUids = split.map((p) => (p['lines'] as Array<{ uid: string }>).map((l) => l.uid));
    expect(lineUids[1]).toContain(one.document!.lines[0]!.uid);
    const files = split.map((p, i) => ({ name: `mudanza.part${i + 1}.yaml`, text: renderYamlPart(p) }));
    const back = loadPlanParts(files, null, { now: NOW });
    expect(back.ok).toBe(true);
    expect(back.document?.lines.map((l) => [l.uid, l.steps.map((s) => s.uid)])).toEqual(one.document?.lines.map((l) => [l.uid, l.steps.map((s) => s.uid)]));
  });

  it('a single file may carry a header with total 1; its footer is still checked', () => {
    const text = envelope(SINGLE, 1, 1);
    expect(loadPlanParts([{ name: 'tasks.yaml', text }], null, { now: NOW }).ok).toBe(true);
    expect(codesOf(loadPlanParts([{ name: 'tasks.yaml', text: text.replace(/end: .*\n$/, '') }], null, { now: NOW }))).toEqual(['part-footer-missing@']);
  });
});
