import { loadPlanText } from '@plan/core/file';
import { describe, expect, it } from 'vitest';
import { selectionComponents } from '../src/services/selectionWork.ts';
const uid = (value: string): string => value.padEnd(64, 'x');

/** Dependency groups include rules that have no visible graph edge. */
describe('bulk selection dependency groups', () => {
  it('shares evaluations for unrelated tasks but not for blocking or date-dependent tasks', () => {
    const yaml = `format: 8
plan:
  uid: ${uid('componentplan')}
  title: Component test
lines:
  - uid: ${uid('componentline')}
    id: COMPONENTS
    name: Steps
    steps:
      - { uid: ${uid('componenta')}, id: A, title: Action A }
      - { uid: ${uid('componentb')}, id: B, title: Independent B }
      - { uid: ${uid('componentc')}, id: C, title: Dependent C, requires: A }
      - { uid: ${uid('componentd')}, id: D, title: Blocked D, blocked_if: A }
      - { uid: ${uid('componente')}, id: E, title: Relative E, date: 'A.done + 1 d' }
`;
    const loaded = loadPlanText(yaml);
    expect(loaded.ok, JSON.stringify(loaded.issues)).toBe(true);
    if (!loaded.plan) throw new Error('Plan did not compile');
    const component = selectionComponents(loaded.plan);
    expect(component('A')).toBe(component('C'));
    expect(component('A')).toBe(component('D'));
    expect(component('A')).toBe(component('E'));
    expect(component('B')).not.toBe(component('A'));
  });
});

describe('large selections are not grouped as one dependency component', () => {
  it('keeps thousands of independent steps independent for bounded bulk checks', () => {
    const steps = Array.from({ length: 5_001 }, (_, index) =>
      `      - { uid: ${uid(`independent${index}`)}, id: STEP${index}, title: Action ${index} }`).join('\n');
    const yaml = `format: 8
plan:
  uid: ${uid('largecomponentplan')}
  title: Large independent plan
lines:
  - uid: ${uid('largecomponentline')}
    id: LARGE
    name: Independent tasks
    steps:
${steps}
`;
    const loaded = loadPlanText(yaml);
    expect(loaded.ok, JSON.stringify(loaded.issues.slice(0, 4))).toBe(true);
    if (!loaded.plan) throw new Error('Large fixture did not compile');
    expect(loaded.plan.topo.length).toBeGreaterThan(5_000);
    const component = selectionComponents(loaded.plan);
    expect(component('STEP0')).not.toBe(component('STEP5000'));
    expect(component('STEP100')).not.toBe(component('STEP101'));
  }, 60_000);
});
