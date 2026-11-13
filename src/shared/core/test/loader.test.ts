import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyFixes, buildJsonSchema, loadPlanDocument, loadPlanText, loadPlanUpload, minimalDocument, renderYaml } from '../src/file/index.ts';
import { blockingIssues, formatReq, isUid, START_ID, START_LANE } from '../src/index.ts';
import { repoRoot, describeIssues, fixturePlan, loadFixture, loadYaml, planWith } from './helpers.ts';
import { FORMAT_VERSION } from '@plan/config';

const UID_A = 'a'.repeat(64);
const UID_B = 'b'.repeat(64);
const NOW = new Date('2026-11-04T10:00');
const codes = (r: { issues: { code: string }[] }) => r.issues.map((i) => i.code);

describe(`format ${FORMAT_VERSION}: basic reading`, () => {
  it('the synthetic plan loads without blocking problems', () => {
    const r = loadFixture('engine.yaml', NOW);
    expect(blockingIssues(r.issues)).toEqual([]);
    expect(r.ok).toBe(true);
    const p = r.plan!;
    expect(p.nodes[START_ID]?.kind).toBe('start');
    expect(p.columns[0]).toEqual([START_LANE]);
    // Steps without requirements come from the implicit start
    expect(p.edges.some((e) => e.from === START_ID && e.to === 'R1' && e.implicit)).toBe(true);
    expect(p.lanes.find((l) => l.id === 'D')?.objective).toBe('END_DEC');
  });

  it('«lines:» or «steps:» left empty are empty lists, never a crash', () => {
    const empty = loadPlanText(`format: ${FORMAT_VERSION}\nplan:\n  title: Empty\n  start: 2026-11-13\nlines:\n`);
    expect(empty.document?.lines).toEqual([]);
    expect(empty.plan?.lanes.filter((l) => !l.synthetic)).toEqual([]);
    const noSteps = loadPlanText(`format: ${FORMAT_VERSION}\nplan:\n  title: Empty\n  start: 2026-11-13\nlines:\n  - id: A\n    name: A line\n    steps:\n`);
    expect(noSteps.document?.lines[0]?.steps).toEqual([]);
  });

  it('gives uids to what has none and reports them as fixes of the document', () => {
    const r = loadYaml(planWith('  - id: A\n    name: A\n    goal: A1\n    steps:\n      - { id: A1, title: One }\n'));
    expect(r.ok).toBe(true);
    const def = r.definition!;
    expect(isUid(def.uid)).toBe(true);
    expect(isUid(def.lanes[0]!.uid)).toBe(true);
    expect(isUid(def.tasks[0]!.uid)).toBe(true);
    expect(r.fixes.filter((f) => f.key === 'uid')).toHaveLength(3);
    // The fixed document, written as YAML, loads again without fixes
    const again = loadPlanText(renderYaml(r.document!));
    expect(again.fixes).toEqual([]);
    expect(again.definition!.tasks[0]!.uid).toBe(def.tasks[0]!.uid);
  });

  it('an invalid or repeated uid is replaced (with a warning)', () => {
    const r = loadYaml(
      planWith(
        `  - id: A\n    uid: "${UID_A}"\n    name: A\n    goal: A2\n    steps:\n      - { uid: "${UID_A}", id: A1, title: One }\n      - { uid: "short", id: A2, title: Two, requires: A1 }\n`,
      ),
    );
    expect(r.ok).toBe(true);
    expect(codes(r)).toEqual(expect.arrayContaining(['uid-duplicate', 'uid-invalid']));
    const uids = new Set([r.definition!.lanes[0]!.uid, ...r.definition!.tasks.map((t) => t.uid)]);
    expect(uids.size).toBe(3);
  });

  it('the order of the file does not change the result', () => {
    const planUid = `  uid: "${'f'.repeat(64)}"\n`;
    const a = loadYaml(
      planWith(
        `  - id: B\n    uid: "${UID_B}"\n    name: B\n    goal: B2\n    steps:\n      - { uid: "${'c'.repeat(64)}", id: B2, title: Two, requires: B1 }\n      - { uid: "${'d'.repeat(64)}", id: B1, title: One }\n  - id: A\n    uid: "${UID_A}"\n    name: A\n    goal: A1\n    steps:\n      - { uid: "${'e'.repeat(64)}", id: A1, title: X, requires: B1 }\n`,
      ).replace('plan:\n', `plan:\n${planUid}`),
    );
    const b = loadYaml(
      planWith(
        `  - id: A\n    uid: "${UID_A}"\n    name: A\n    goal: A1\n    steps:\n      - { uid: "${'e'.repeat(64)}", id: A1, title: X, requires: B1 }\n  - id: B\n    uid: "${UID_B}"\n    name: B\n    goal: B2\n    steps:\n      - { uid: "${'d'.repeat(64)}", id: B1, title: One }\n      - { uid: "${'c'.repeat(64)}", id: B2, title: Two, requires: B1 }\n`,
      ).replace('plan:\n', `plan:\n${planUid}`),
    );
    expect(a.ok && b.ok).toBe(true);
    expect(a.plan!.topo).toEqual(b.plan!.topo);
    expect(a.plan!.columns).toEqual(b.plan!.columns);
    expect(a.plan!.edges.map((e) => `${e.from}>${e.to}`)).toEqual(b.plan!.edges.map((e) => `${e.from}>${e.to}`));
  });

  it('«order» sets the column; without it, by key', () => {
    const r = loadYaml(
      planWith('  - { id: ZZ, name: Z, goal: Z1, steps: [{ id: Z1, title: z }] }\n  - { id: AA, name: A, goal: A1, steps: [{ id: A1, title: a }] }\n  - { id: MM, name: M, order: 1, goal: M1, steps: [{ id: M1, title: m }] }\n'),
    );
    expect(r.plan!.columns.map((c) => c[0])).toEqual([START_LANE, 'MM', 'AA', 'ZZ']);
  });

  it('a missing goal is inferred (with a warning); an unknown one is an error', () => {
    const r = loadYaml(planWith('  - id: A\n    name: A\n    steps:\n      - { id: A1, title: One }\n      - { id: A2, title: Two, requires: A1 }\n'));
    expect(r.definition!.lanes[0]!.objective).toBe('A2');
    expect(codes(r)).toContain('goal-inferred');
    const bad = loadYaml(planWith('  - id: A\n    name: A\n    goal: MISSING\n    steps:\n      - { id: A1, title: One }\n'));
    expect(blockingIssues(bad.issues).map((i) => i.code)).toContain('ref-unknown');
    expect(bad.ok).toBe(false);
  });

  it('keys in other languages, synonyms and typos are rejected, naming the English key', () => {
    const r = loadYaml(`format: ${FORMAT_VERSION}\nplan: { titulo: Mudanza, start: "2026-11-04" }\nlines:\n  - id: C\n    nombre: Casa\n    goal: C1\n    steps: [{ id: C1, Title: Pintar, fecha: "2026-11-10", tittle: x }]\n`);
    expect(r.ok).toBe(false);
    const wrong = r.issues.filter((i) => i.code === 'key-not-canonical').map((i) => [i.params['key'], i.params['expected']]);
    expect(wrong).toEqual(expect.arrayContaining([['titulo', 'title'], ['nombre', 'name'], ['Title', 'title'], ['fecha', 'date']]));
    expect(r.issues.find((i) => i.code === 'format-english')?.severity).toBe('info');
    // unknown keys are errors too (free keys start with x- or _)
    expect(codes(loadYaml(planWith('  - { id: A, name: A, goal: A1, steps: [{ id: A1, title: One, colour_of_box: red }] }\n')))).toContain('key-unknown');
    expect(loadYaml(planWith('  - { id: A, name: A, goal: A1, x-note: mine, steps: [{ id: A1, title: One, _private: 1 }] }\n')).ok).toBe(true);
  });

  it('fixed values are English and exact', () => {
    const bad = loadYaml(planWith('  - { id: A, name: A, goal: A1, priority: alta, archived: "sí", steps: [{ id: A1, title: One, type: tarea }] }\n'));
    expect(bad.ok).toBe(false);
    const pairs = bad.issues.filter((i) => i.code === 'value-not-canonical').map((i) => [i.params['value'], i.params['expected']]);
    expect(pairs).toEqual(expect.arrayContaining([['alta', 'high'], ['sí', 'true'], ['tarea', 'task']]));
    // REQ_PRIORITY_EDIT: very_high, high, normal, low; older values are named to explain the rejection
    const good = loadYaml(planWith('  - { id: A, name: A, goal: A1, priority: low, steps: [{ id: A1, title: One, type: wait }] }\n'));
    expect(good.ok).toBe(true);
    expect(good.plan!.lanes.find((l) => l.id === 'A')?.priority).toBe('low');
    const old = loadYaml(planWith('  - { id: A, name: A, goal: A1, priority: optional, steps: [{ id: A1, title: One }] }\n'));
    expect(old.issues.find((i) => i.code === 'value-not-canonical')?.params).toMatchObject({ value: 'optional', expected: 'low' });
    expect(codes(loadYaml(planWith('  - { id: A, name: A, goal: A1, color: rojo, steps: [{ id: A1, title: One }] }\n')))).toContain('value-not-canonical');
  });

  it('expressions are written in one canonical English form', () => {
    const expr = (field: string, value: string) => {
      const r = loadYaml(planWith(`  - id: A\n    name: A\n    goal: A2\n    steps:\n      - { id: A1, title: One, date: "2026-11-10" }\n      - { id: A2, title: Two, requires: A1, ${field}: "${value}" }\n`));
      return r.issues.find((i) => i.code === 'expr-not-canonical')?.params['expected'] ?? null;
    };
    expect(expr('date', 'A1 + 8 bd')).toBeNull();
    expect(expr('date', 'A1.done + 2 w | A1 + 1 d')).toBeNull();
    expect(expr('date', 'A1 + 8 días hábiles')).toBe('A1 + 8 bd');
    expect(expr('date', '3 days after A1')).toBe('A1 + 3 d');
    expect(expr('date', 'hoy + 1 d')).toBe('today + 1 d');
    expect(expr('date', 'A1.fecha')).toBe('A1');
    expect(expr('date', '10/11/2026')).toBe('2026-11-10');
    expect(expr('duration', '90 min')).toBeNull();
    expect(expr('duration', '2 horas')).toBe('2 h');
    const req = (value: string) => {
      const r = loadYaml(planWith(`  - id: A\n    name: A\n    goal: A3\n    steps:\n      - { id: A1, title: One }\n      - { id: A2, title: Two }\n      - { id: A3, title: Three, requires: "${value}" }\n`));
      return r.issues.find((i) => i.code === 'expr-not-canonical')?.params['expected'] ?? null;
    };
    expect(req('A1 and (A2 or A1)')).toBeNull();
    expect(req('A1 y A2')).toBe('A1 and A2');
    expect(req('A1 AND A2')).toBe('A1 and A2');
    expect(req('A1 & A2')).toBe('A1 and A2');
  });

  it('tabs group lines; unknown tab keys are errors', () => {
    const tabs = 'tabs:\n  - { id: HEALTH, name: Salud, icon: heart-pulse }\n  - { id: WORK, name: Trabajo }\n';
    const r = loadYaml(planWith('  - { id: A, name: A, goal: A1, tabs: [HEALTH, WORK], steps: [{ id: A1, title: One }] }\n', tabs));
    expect(r.ok).toBe(true);
    expect(r.plan!.tabs.map((t) => t.id)).toEqual(['HEALTH', 'WORK']);
    expect(r.plan!.lanes.find((l) => l.id === 'A')?.tabs).toEqual(['HEALTH', 'WORK']);
    const bad = loadYaml(planWith('  - { id: A, name: A, goal: A1, tabs: [HOME], steps: [{ id: A1, title: One }] }\n', tabs));
    expect(codes(bad)).toContain('tab-unknown');
  });

  it('a file of another format version is rejected', () => {
    expect(codes(loadYaml('format: 4\nplan: { title: P }\nlines: []\n'))).toContain('format-unsupported');
    expect(loadYaml('format: 4\nplan: { title: P }\nlines: []\n').ok).toBe(false);
  });

  it('START in requirements or dates is the implicit start', () => {
    const r = loadYaml(planWith('  - id: A\n    name: A\n    goal: A1\n    steps:\n      - { id: A1, title: One, requires: START, date: "start + 2 d" }\n'));
    expect(r.ok).toBe(true);
    expect(r.plan!.nodes['A1']!.req).toBeNull();
    const d = r.plan!.nodes['A1']!.timing.date;
    expect(d?.type === 'calc' && d.base.type).toBe('start');
  });

  it('other fields: tags, address, duration', () => {
    const r = loadYaml(
      planWith(
        '  - id: A\n    name: A\n    goal: A1\n    steps:\n      - id: A1\n        title: Meeting\n        tags: [work, "#urgent"]\n        address: "742 Evergreen Terrace"\n        date: "2026-11-10 09:00"\n        duration: "90 min"\n',
      ),
    );
    const t = r.plan!.nodes['A1']!;
    expect(t.tags).toEqual(['work', 'urgent']);
    expect(t.address).toBe('742 Evergreen Terrace');
    expect(t.timing.duration?.offsets).toEqual([{ n: 90, unit: 'min' }]);
  });

  it('an empty file (or only comments) is «empty»; the minimal document is valid', () => {
    expect(loadPlanText('').empty).toBe(true);
    // a list of dates is read as «the first of these that exists»
    const firstOf = loadPlanText(`format: ${FORMAT_VERSION}\nplan: { title: P, start: 2026-11-02 }\nlines:\n  - id: L\n    name: L\n    goal: B\n    steps:\n      - { id: A, title: A, date: 2026-11-10 }\n      - { id: B, title: B, not_before: [A.auto, A + 1 d] }\n`);
    expect(firstOf.issues.filter((i) => i.code === 'value-dropped')).toEqual([]);
    expect(firstOf.document?.lines[0]?.steps[1]?.not_before).toBe('A.auto | A + 1 d');
    expect(loadPlanText('\n# nothing\n   \n').empty).toBe(true);
    const m = loadPlanDocument(minimalDocument('My plan', NOW), { now: NOW });
    expect(m.ok).toBe(true);
    expect(m.fixes).toEqual([]);
    expect(m.definition!.lanes).toEqual([]);
    expect(m.definition!.start).toBe('2026-11-04');
  });

  it('control characters and custom YAML tags do not get through', () => {
    const r = loadPlanText(`format: ${FORMAT_VERSION}\nplan: { title: "Hello\u0007" }\nlines: []\n`);
    expect(r.ok).toBe(true);
    expect(r.definition!.title).toBe('Hello');
    const evil = loadPlanText(`format: ${FORMAT_VERSION}\nplan: !!js/function "function(){}"\nlines: []\n`);
    // An unknown tag never creates functions or objects: at most it stays as text
    expect(typeof (evil.definition?.title ?? '')).toBe('string');
  });

  it('«requires: A and not B» becomes blocked_if', () => {
    const r = loadYaml(planWith('  - id: A\n    name: A\n    goal: X\n    steps:\n      - { id: P, title: P }\n      - { id: Q, title: Q }\n      - { id: X, title: X, requires: "P and not Q" }\n'));
    expect(formatReq(r.plan!.nodes['X']!.req)).toBe('P');
    expect(formatReq(r.plan!.nodes['X']!.blockIf)).toBe('Q');
  });

  it('series: instances have a derived, stable uid', () => {
    const text = planWith(`  - id: A\n    name: A\n    goal: S\n    steps:\n      - { uid: "${UID_A}", id: S, title: Session, date: "2026-11-10", repeat: { times: 3, every: "1 w" } }\n`);
    const a = loadYaml(text).plan!;
    const b = loadYaml(text).plan!;
    expect(a.nodes['S_2']!.uid).toBe(b.nodes['S_2']!.uid);
    expect(a.nodes['S']!.uid).toBe(UID_A);
    expect(new Set(['S_1', 'S_2', 'S_3'].map((k) => a.nodes[k]!.uid)).size).toBe(3);
  });
});

describe(`format ${FORMAT_VERSION}: contradictions are errors, unmet deadlines are warnings`, () => {
  const steps = (s: string) => loadYaml(planWith(`  - id: A\n    name: A\n    goal: Z\n    steps:\n${s}      - { id: Z, type: milestone, title: End }\n`), NOW);

  it('a step scheduled after its own hard deadline', () => {
    const r = steps('      - { id: X, title: X, date: "2026-12-10", deadline: "2026-12-01" }\n');
    expect(r.ok).toBe(false);
    const e = r.issues.find((i) => i.code === 'date-after-deadline')!;
    expect(e.severity).toBe('error');
    expect(e.params).toMatchObject({ step: 'X', date: '2026-12-10', deadline: '2026-12-01' });
    expect(e.line).toBe(10);
  });

  it('a range that ends before it starts', () => {
    const r = steps('      - { id: X, title: X, date: { from: "2026-12-10", to: "2026-12-01" } }\n');
    expect(r.ok).toBe(false);
    expect(r.issues.find((i) => i.code === 'range-reversed')?.severity).toBe('error');
  });

  it('a fixed date before its requirement can be done', () => {
    const r = steps('      - { id: P, title: P, not_before: "2026-12-20" }\n      - { id: X, title: X, requires: P, date: "2026-12-10" }\n');
    expect(r.ok).toBe(false);
    expect(r.issues.find((i) => i.code === 'date-before-requirement')?.params).toMatchObject({ step: 'X', ref: 'P' });
  });

  it('a deadline that may not be met is only a warning', () => {
    const r = steps('      - { id: P, title: P, not_before: "2026-12-20" }\n      - { id: X, title: X, requires: P, deadline: "2026-12-10" }\n');
    expect(r.ok).toBe(true);
    expect(r.issues.find((i) => i.code === 'deadline-unreachable')?.severity).toBe('warning');
  });

  it('A requires B and B requires A: an error that names the cycle', () => {
    const r = steps('      - { id: P, title: P, requires: Q }\n      - { id: Q, title: Q, requires: P }\n');
    expect(r.ok).toBe(false);
    const c = r.issues.find((i) => i.code === 'cycle')!;
    expect(c.severity).toBe('error');
    expect(String(c.params['cycle'])).toMatch(/P.*Q.*P|Q.*P.*Q/);
  });
});

describe('updating a plan («mode: update», REQ_UPDATE_NO_DELETE)', () => {
  const current = loadYaml(
    planWith(
      `  - { id: A, uid: "${UID_A}", name: A, goal: A1, steps: [{ id: A1, title: One }] }\n  - { id: B, uid: "${UID_B}", name: B, goal: B1, steps: [{ id: B1, title: Two, requires: A1 }] }\n`,
    ),
    NOW,
  );

  it('changes what the file names, adds what is new and keeps everything absent (absence never deletes)', () => {
    const text = `format: ${FORMAT_VERSION}\nmode: update\nlines:\n  - { id: A, name: A renamed, goal: A2, steps: [{ id: A2, title: Two, requires: A1 }] }\n  - { id: C, name: C, goal: C1, steps: [{ id: C1, title: Three }] }\n`;
    const r = loadPlanUpload(text, current.document, { now: NOW, previous: current.definition });
    expect(r.ok).toBe(true);
    expect(r.mode).toBe('update');
    expect(r.merge).toEqual({ replaced: ['A renamed'], added: ['C'], removed: [] });
    const lines = r.document!.lines;
    // B was not in the file: kept; A1 was not in the file: kept, with its uid
    expect(lines.map((l) => l.id)).toEqual(['A', 'B', 'C']);
    expect(lines[0]!.uid).toBe(UID_A);
    expect(lines[0]!.name).toBe('A renamed');
    expect(lines[0]!.steps.map((s) => s.id)).toEqual(['A1', 'A2']);
    expect(lines[0]!.steps.find((s) => s.id === 'A1')!.uid).toBe(current.document!.lines[0]!.steps[0]!.uid);
    expect(r.update?.created.map((c) => c.id)).toEqual(expect.arrayContaining(['A2', 'C', 'C1']));
  });

  it('deletes only what «delete» names by uid, and lists the consequences', () => {
    const b1 = current.document!.lines[1]!.steps[0]!.uid;
    const a1 = current.document!.lines[0]!.steps[0]!.uid;
    const text = `format: ${FORMAT_VERSION}\nmode: update\ndelete:\n  - { uid: "${a1}", kind: step, id: A1 }\nlines: []\n`;
    const r = loadPlanUpload(text, current.document, { now: NOW, previous: current.definition });
    expect(r.ok, describeIssues(r)).toBe(true);
    expect(r.document!.lines.flatMap((l) => l.steps.map((s) => s.id))).toEqual(['B1']);
    // The goal of A and the requirement of B1 pointed to A1: both are removed and reported
    expect(r.update?.deleted).toEqual([expect.objectContaining({ kind: 'step', uid: a1, id: 'A1', detached: [{ owner: 'A', what: 'goal' }, { owner: 'B1', what: 'requires' }] })]);
    expect(r.document!.lines[1]!.steps[0]!.uid).toBe(b1);
  });

  it('refuses an unknown uid, a uid that is also written, the wrong kind, and «delete» without «mode: update»', () => {
    const a1 = current.document!.lines[0]!.steps[0]!.uid;
    const missing = loadPlanUpload(`format: ${FORMAT_VERSION}\nmode: update\ndelete:\n  - { uid: "${'Z'.repeat(64)}", kind: step }\nlines: []\n`, current.document, { now: NOW });
    expect(missing.issues.find((i) => i.code === 'delete-unknown')).toMatchObject({ severity: 'error', line: 4 });
    const both = loadPlanUpload(`format: ${FORMAT_VERSION}\nmode: update\ndelete:\n  - { uid: "${a1}", kind: step }\nlines:\n  - { id: A, uid: "${UID_A}", name: A, steps: [{ id: A1, uid: "${a1}", title: Uno }] }\n`, current.document, { now: NOW });
    expect(both.issues.map((i) => i.code)).toContain('delete-kept');
    const kind = loadPlanUpload(`format: ${FORMAT_VERSION}\nmode: update\ndelete:\n  - { uid: "${UID_A}", kind: step }\nlines: []\n`, current.document, { now: NOW });
    expect(kind.issues.find((i) => i.code === 'delete-unknown')?.params).toMatchObject({ found: 'line', kind: 'step' });
    const full = loadPlanUpload(planWith('  - { id: C, name: C, goal: C1, steps: [{ id: C1, title: Tres }] }\n').replace('lines:', `delete:\n  - { uid: "${a1}", kind: step }\nlines:`), current.document, { now: NOW });
    expect(full.issues.map((i) => i.code)).toContain('delete-mode');
  });

  it('a step written under another line moves with its uid; a renamed key keeps the identity', () => {
    const a1 = current.document!.lines[0]!.steps[0]!.uid;
    const text = `format: ${FORMAT_VERSION}\nmode: update\nlines:\n  - { id: B, uid: "${UID_B}", name: B, steps: [{ id: A1_NEW, uid: "${a1}", title: Uno movido }] }\n`;
    const r = loadPlanUpload(text, current.document, { now: NOW, previous: current.definition });
    expect(r.update?.moved).toEqual([{ uid: a1, id: 'A1_NEW', from: 'A', to: 'B' }]);
    // B1 still requires A1 by its old key: the file must rename the references too, so it is reported
    expect(r.issues.some((i) => i.code === 'ref-unknown' && i.params['ref'] === 'A1')).toBe(true);
  });

  it('problems point at the line of the file; problems elsewhere are marked «existing»', () => {
    const text = `format: ${FORMAT_VERSION}\nmode: update\nlines:\n  - id: A\n    name: A\n    goal: A9X\n    steps:\n      - { id: A9, title: Other }\n`;
    const r = loadPlanUpload(text, current.document, { now: NOW, previous: current.definition });
    expect(r.ok).toBe(false);
    const goal = r.issues.find((i) => i.code === 'goal-invalid' || (i.code === 'ref-unknown' && i.path?.[2] === 'goal'));
    expect(goal?.line).toBe(6);
  });

  it('without «mode: update» the file replaces the whole plan', () => {
    const r = loadPlanUpload(planWith('  - { id: C, name: C, goal: C1, steps: [{ id: C1, title: Three }] }\n'), current.document, { now: NOW });
    expect(r.mode).toBe('full');
    expect(r.document!.lines.map((l) => l.id)).toEqual(['C']);
  });
});

describe('project files', () => {
  const dir = repoRoot();
  it.skipIf(!dir)('the examples load without blocking problems nor fixes', () => {
    // One folder per language (es, en, pt), one folder per example inside
    const examples = join(dir ?? '', 'examples');
    const files = existsSync(examples)
      ? readdirSync(examples)
          // The languages are folders (examples/README.md describes them)
          .filter((lang) => statSync(join(examples, lang)).isDirectory())
          .flatMap((lang) => readdirSync(join(examples, lang)).map((d) => join(examples, lang, d, 'tasks.yaml')))
          .filter(existsSync)
      : [];
    expect(files.length).toBeGreaterThan(30);
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      const r = loadPlanText(text, { now: NOW });
      expect(blockingIssues(r.issues), f).toEqual([]);
      expect(r.fixes, f).toEqual([]);
      // The canonical plan format: English keys, nothing for the tolerant reader to translate
      expect(text.split('\n'), f).toContain(`format: ${FORMAT_VERSION}`);
      expect(r.issues.filter((i) => i.severity !== 'info').map((i) => i.code), f).toEqual([]);
    }
  });
  it.skipIf(!dir)('the published JSON schema is up to date', () => {
    const f = join(dir ?? '', 'schema', 'tasks.schema.json');
    expect(JSON.parse(readFileSync(f, 'utf8'))).toEqual(JSON.parse(JSON.stringify(buildJsonSchema())));
  });
  it('compiles the synthetic plan', () => {
    expect(Object.keys(fixturePlan('engine.yaml').nodes).length).toBeGreaterThan(20);
  });
  it('applyFixes writes generated values into a document', () => {
    const r = loadYaml(planWith('  - id: A\n    name: A\n    goal: A1\n    steps:\n      - { title: One }\n'));
    const doc = structuredClone(r.document!);
    applyFixes(doc, r.fixes);
    expect(doc.lines[0]!.steps[0]!.id).toBeTruthy();
  });
});
