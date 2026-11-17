import { describe, expect, it } from 'vitest';
import { loadPlanText, renderYaml } from '../src/file/index.ts';
import { describeIssues, loadYaml, planWith } from './helpers.ts';
import { APP_VERSION, FORMAT_VERSION } from '@plan/config';

const NOW = new Date('2026-11-10T12:00:00');
const U = (c: string) => c.repeat(64);

describe(`format ${FORMAT_VERSION} contract (REQ_SCHEMA_VERSION, REQ_UID_DB)`, () => {
  it(`format ${FORMAT_VERSION} is the only version: another one is named with the expected version and nothing is accepted`, () => {
    const r = loadPlanText(planWith('  - { id: A, name: A, goal: A1, steps: [{ id: A1, title: One }] }\n').replace(`format: ${FORMAT_VERSION}`, 'format: 1'), { now: NOW });
    expect(r.ok).toBe(false);
    expect(r.issues.find((i) => i.code === 'format-unsupported')).toMatchObject({ severity: 'error', params: { found: '1', version: APP_VERSION } });
  });

  it('a uid is unique across tabs, groups, lines and steps: a repeated one is replaced and reported', () => {
    const text = `format: ${FORMAT_VERSION}\nplan:\n  uid: "${U('P')}"\n  title: T\n  start: 2026-11-02\ntabs:\n  - { uid: "${U('X')}", id: TAB, name: Tab }\ngroups:\n  - { uid: "${U('X')}", id: BOX, name: Box }\nlines:\n  - { uid: "${U('L')}", id: L, name: L, goal: A, steps: [{ uid: "${U('X')}", id: A, title: One, group: BOX }] }\n`;
    const r = loadPlanText(text, { now: NOW });
    const dups = r.issues.filter((i) => i.code === 'uid-duplicate');
    expect(dups.map((i) => i.params['kind'])).toEqual(['group', 'step']);
    const uids = [r.definition!.tabs[0]!.uid, r.definition!.groups![0]!.uid, r.definition!.tasks[0]!.uid];
    expect(new Set(uids).size).toBe(3);
    expect(uids[0]).toBe(U('X'));
    expect(r.fixes.map((f) => f.path.join('.'))).toEqual(['groups.0.uid', 'lines.0.steps.0.uid']);
  });

  it(`export → import keeps the uids, keys and ${FORMAT_VERSION} fields of the plan`, () => {
    const lines = `  - uid: "${U('L')}"
    id: L
    name: Line
    priority: very_high
    goal: B
    steps:
      - { uid: "${U('A')}", id: A, title: One, priority: low, group: BOX, quantity: { unit: km, required: 5 } }
      - { uid: "${U('B')}", id: B, title: Two, requires: "A>=50%", exclusive: ROOM, retry: { exit: [C], max_attempts: 4 } }
      - { uid: "${U('C')}", id: C, title: Three, requires: B, blocks: { targets: [L], when: doing, reason: Busy }, money: { currency: USD, amount: "10.50", mode: funds } }
      - { uid: "${U('D')}", id: D, title: Routine, recurrence: { every: 1 w, on: [mon, thu], from: "2026-11-02 08:00", zone: Europe/Madrid, goal: { successes: 2, period: 1 w } } }
      - { uid: "${U('E')}", id: E, type: decision, title: Decide, selection: multiple, options: [One, Two] }
`;
    const extra = `groups:\n  - { uid: "${U('G')}", id: BOX, name: Box }\n`;
    const r = loadYaml(planWith(lines, '').replace('lines:', `${extra}lines:`), NOW);
    expect(r.ok, describeIssues(r)).toBe(true);
    const yaml = renderYaml(r.document!);
    const back = loadYaml(yaml, NOW);
    expect(back.ok, describeIssues(back)).toBe(true);
    expect(back.document).toEqual(r.document);
    expect(back.definition?.tasks.map((t) => [t.uid, t.id, t.priority ?? null, t.group ?? null, t.exclusive ?? null])).toEqual(r.definition?.tasks.map((t) => [t.uid, t.id, t.priority ?? null, t.group ?? null, t.exclusive ?? null]));
    expect(yaml.split('\n')).toContain(`format: ${FORMAT_VERSION}`);
  });
});
