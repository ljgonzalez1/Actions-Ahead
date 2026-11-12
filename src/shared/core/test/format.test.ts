import { describe, expect, it } from 'vitest';
import { loadPlanText, renderYaml } from '../src/file/index.ts';
import { describeIssues, loadYaml, planWith } from './helpers.ts';

const NOW = new Date('2026-11-10T12:00:00');
const U = (c: string) => c.repeat(64);

describe('format 0.8.3 contract (AP2_SCHEMA_VERSION, AP2_UID_DB)', () => {
  it('format 0.8.3 is the only version: another one is named with the expected version and nothing is accepted', () => {
    const r = loadPlanText(planWith('  - { id: A, name: A, goal: A1, steps: [{ id: A1, title: Uno }] }\n').replace('format: 0.8.3', 'format: 1'), { now: NOW });
    expect(r.ok).toBe(false);
    expect(r.issues.find((i) => i.code === 'format-unsupported')).toMatchObject({ severity: 'error', params: { found: '1', version: '0.8.3' } });
  });

  it('a uid is unique across tabs, groups, lines and steps: a repeated one is replaced and reported', () => {
    const text = `format: 0.8.3\nplan:\n  uid: "${U('P')}"\n  title: T\n  start: 2026-11-02\ntabs:\n  - { uid: "${U('X')}", id: TAB, name: Pestaña }\ngroups:\n  - { uid: "${U('X')}", id: CAJA, name: Caja }\nlines:\n  - { uid: "${U('L')}", id: L, name: L, goal: A, steps: [{ uid: "${U('X')}", id: A, title: Uno, group: CAJA }] }\n`;
    const r = loadPlanText(text, { now: NOW });
    const dups = r.issues.filter((i) => i.code === 'uid-duplicate');
    expect(dups.map((i) => i.params['kind'])).toEqual(['group', 'step']);
    const uids = [r.definition!.tabs[0]!.uid, r.definition!.groups![0]!.uid, r.definition!.tasks[0]!.uid];
    expect(new Set(uids).size).toBe(3);
    expect(uids[0]).toBe(U('X'));
    expect(r.fixes.map((f) => f.path.join('.'))).toEqual(['groups.0.uid', 'lines.0.steps.0.uid']);
  });

  it('export → import keeps the uids, keys and v0.8.3 fields of the plan', () => {
    const lines = `  - uid: "${U('L')}"
    id: L
    name: Línea
    priority: very_high
    goal: B
    steps:
      - { uid: "${U('A')}", id: A, title: Uno, priority: low, group: CAJA, quantity: { unit: km, required: 5 } }
      - { uid: "${U('B')}", id: B, title: Dos, requires: "A>=50%", exclusive: SALA, retry: { exit: [C], max_attempts: 4 } }
      - { uid: "${U('C')}", id: C, title: Tres, requires: B, blocks: { targets: [L], when: doing, reason: Ocupado }, money: { currency: USD, amount: "10.50", mode: funds } }
      - { uid: "${U('D')}", id: D, title: Rutina, recurrence: { every: 1 w, on: [mon, thu], from: "2026-11-02 08:00", zone: Europe/Madrid, goal: { successes: 2, period: 1 w } } }
      - { uid: "${U('E')}", id: E, type: decision, title: Decidir, selection: multiple, options: [Uno, Dos] }
`;
    const extra = `groups:\n  - { uid: "${U('G')}", id: CAJA, name: Caja }\n`;
    const r = loadYaml(planWith(lines, '').replace('lines:', `${extra}lines:`), NOW);
    expect(r.ok, describeIssues(r)).toBe(true);
    const yaml = renderYaml(r.document!);
    const back = loadYaml(yaml, NOW);
    expect(back.ok, describeIssues(back)).toBe(true);
    expect(back.document).toEqual(r.document);
    expect(back.definition?.tasks.map((t) => [t.uid, t.id, t.priority ?? null, t.group ?? null, t.exclusive ?? null])).toEqual(r.definition?.tasks.map((t) => [t.uid, t.id, t.priority ?? null, t.group ?? null, t.exclusive ?? null]));
    expect(yaml).toMatch(/^format: 0\.8\.3$/m);
  });
});
